import { isDeepStrictEqual } from 'node:util';
import {
  type KindDefinition,
  type PresetSnapshot,
  readSteps,
  RucherError,
  type Step,
  type StepProblem,
  type StepStatus,
  type Deliver,
} from '@rucher/protocol';
import { type Ctx, nowIso } from './context.ts';
import { transaction } from './db/transaction.ts';
import { requireJob } from './jobs.ts';
import { loopProblems } from './step-state.ts';

export interface JobStep {
  job: number;
  // As written, with its place in the list.
  step: Step;
  status: StepStatus;
  // The agent that does or did it.
  agentId: number | null;
  // The loop's rounds already sent back, on the step that declares it.
  round: number;
  updatedAt: string;
}

interface JobStepRow {
  job: number;
  definition: string;
  status: StepStatus;
  agent_id: number | null;
  round: number;
  updated_at: string;
}

function toJobStep(row: JobStepRow): JobStep {
  return {
    job: Number(row.job),
    step: JSON.parse(row.definition) as Step,
    status: row.status,
    agentId: row.agent_id === null ? null : Number(row.agent_id),
    round: Number(row.round),
    updatedAt: row.updated_at,
  };
}

export function listJobSteps(ctx: Ctx, job: number): JobStep[] {
  const rows = ctx.db
    .prepare('SELECT * FROM job_steps WHERE job = ? ORDER BY position')
    .all(job) as unknown as JobStepRow[];
  return rows.map(toJobStep);
}

// An agent continued from step to step holds several: the running one, else the last it touched.
export function stepOfAgent(ctx: Ctx, agentId: number): JobStep | undefined {
  const row = ctx.db
    .prepare(
      `SELECT * FROM job_steps WHERE agent_id = ?
       ORDER BY status = 'running' DESC, updated_at DESC, position DESC LIMIT 1`,
    )
    .get(agentId) as JobStepRow | undefined;
  return row && toJobStep(row);
}

const linked = (step: Step): string[] =>
  [step.target, step.continue, step.loop?.back, ...(step.deps ?? [])].filter(
    (id) => id !== undefined,
  );

/** The steps tied to one, in the job's order. */
export function chainOf(rows: readonly JobStep[], id: string): JobStep[] {
  const ids = new Set([id]);
  let size = 0;
  while (size < ids.size) {
    size = ids.size;
    for (const { step } of rows) {
      const ties = linked(step);
      if (ids.has(step.id)) for (const tie of ties) ids.add(tie);
      else if (ties.some((tie) => ids.has(tie))) ids.add(step.id);
    }
  }
  return rows.filter(({ step }) => ids.has(step.id));
}

// What keeps steps from joining those a job holds.
function stepClashes(kept: readonly Step[], added: readonly Step[]): StepProblem[] {
  const taken = new Set(kept.map(({ id }) => id));
  const twice = added
    .filter(({ id }) => taken.has(id))
    .map(({ id }) => ({ step: id, field: 'id', message: 'is used twice' }));
  return [...twice, ...loopProblems([...kept, ...added])];
}

function refuseSteps(problems: readonly StepProblem[]): void {
  if (problems.length === 0) return;
  const lines = problems.map(({ step, field, message }) => `${step} ${field}: ${message}`);
  throw new RucherError('INVALID_INPUT', `Steps refused. ${lines.join('; ')}`);
}

/** Appends steps to a job, all of them or none. */
export function addJobSteps(
  ctx: Ctx,
  session: string,
  job: number,
  values: readonly unknown[],
): JobStep[] {
  requireJob(ctx, session, job);
  const { steps, problems } = readSteps(values);
  const kept = listJobSteps(ctx, job).map(({ step }) => step);
  refuseSteps([...problems, ...stepClashes(kept, steps)]);
  const taken = kept.length;
  const insert = ctx.db.prepare(
    `INSERT INTO job_steps (job, id, position, definition, updated_at) VALUES (?, ?, ?, ?, ?)`,
  );
  const at = nowIso(ctx);
  transaction(ctx, () => {
    for (const [index, step] of steps.entries()) {
      insert.run(job, step.id, taken + index, JSON.stringify(step), at);
    }
  });
  return listJobSteps(ctx, job);
}

export interface JobStepUpdate {
  status?: StepStatus | undefined;
  agentId?: number | undefined;
  round?: number | undefined;
}

export function updateJobStep(
  ctx: Ctx,
  session: string,
  job: number,
  id: string,
  update: JobStepUpdate,
): void {
  requireJob(ctx, session, job);
  if (
    update.agentId !== undefined &&
    !ctx.db
      .prepare('SELECT 1 FROM agents WHERE id = ? AND session = ?')
      .get(update.agentId, session)
  ) {
    throw new RucherError('AGENT_NOT_FOUND', `No agent ${update.agentId} in this session`);
  }
  const { changes } = ctx.db
    .prepare(
      `UPDATE job_steps SET status = COALESCE(?, status), agent_id = COALESCE(?, agent_id),
         round = COALESCE(?, round), updated_at = ?
       WHERE job = ? AND id = ?`,
    )
    .run(update.status ?? null, update.agentId ?? null, update.round ?? null, nowIso(ctx), job, id);
  if (!changes) throw new RucherError('INVALID_INPUT', `Job ${job} has no step ${id}`);
}

/** A step of an approved plan, with what it was approved to run as. */
export interface FrozenStep {
  // As frozen: its kind, run, mode, level and loop rounds all set.
  step: Step;
  // As the plan writes it, to tell what an amendment changes.
  written: Step;
  kindDef: KindDefinition;
  preset?: PresetSnapshot | undefined;
  // What the run leaves to the harness, whatever a config says later.
  left?: ('model' | 'effort')[] | undefined;
  // How far its worktree goes when the plan does not say, as configured at the approval.
  deliver?: Deliver | undefined;
}

export interface PlanJobStep extends FrozenStep {
  job: number;
  status: StepStatus;
  agentId: number | null;
  position: number;
}

interface PlanStepRow {
  job: number;
  id: string;
  position: number;
  definition: string;
  status: StepStatus;
  agent_id: number | null;
  preset_def: string;
  kind_def: string;
}

/** The steps the approval of an agent's plan wrote. */
export function listPlanSteps(ctx: Ctx, planAgent: number): PlanJobStep[] {
  return frozenSteps(ctx, "json_extract(preset_def, '$.plan') = ?", planAgent);
}

/** The open jobs of a session that hold steps of an approved plan. */
export function listPlanJobs(ctx: Ctx, session: string): number[] {
  const rows = ctx.db
    .prepare(
      `SELECT id FROM jobs WHERE session = ? AND state = 'open' AND EXISTS
         (SELECT 1 FROM job_steps WHERE job = jobs.id AND preset_def IS NOT NULL) ORDER BY id`,
    )
    .all(session) as unknown as { id: number }[];
  return rows.map(({ id }) => Number(id));
}

/** Whether the agent does a step of an approved plan. */
export function isPlanAgent(ctx: Ctx, agentId: number): boolean {
  return !!ctx.db
    .prepare('SELECT 1 FROM job_steps WHERE agent_id = ? AND preset_def IS NOT NULL')
    .get(agentId);
}

/** Whether the agent has a step of an approved plan under way: one settled covers nothing more. */
export function hasApprovedWork(ctx: Ctx, agentId: number): boolean {
  return !!ctx.db
    .prepare(
      `SELECT 1 FROM job_steps WHERE agent_id = ? AND preset_def IS NOT NULL
         AND status NOT IN ('done', 'skipped')`,
    )
    .get(agentId);
}

/** A job's steps that an approved plan froze. */
export function listFrozenSteps(ctx: Ctx, job: number): PlanJobStep[] {
  return frozenSteps(ctx, 'job = ? AND preset_def IS NOT NULL', job);
}

function frozenSteps(ctx: Ctx, where: string, param: number): PlanJobStep[] {
  const rows = ctx.db
    .prepare(
      `SELECT job, id, position, definition, status, agent_id, preset_def, kind_def FROM job_steps
       WHERE ${where} ORDER BY position`,
    )
    .all(param) as unknown as PlanStepRow[];
  return rows.map((row) => {
    const { written, preset, left, deliver } = JSON.parse(row.preset_def) as Pick<
      FrozenStep,
      'written' | 'preset' | 'left' | 'deliver'
    >;
    return {
      job: Number(row.job),
      status: row.status,
      agentId: row.agent_id === null ? null : Number(row.agent_id),
      position: Number(row.position),
      step: JSON.parse(row.definition) as Step,
      written,
      kindDef: JSON.parse(row.kind_def) as KindDefinition,
      ...(preset ? { preset } : {}),
      ...(left ? { left } : {}),
      ...(deliver ? { deliver } : {}),
    };
  });
}

const started = ({ status, agentId }: PlanJobStep) =>
  agentId !== null || (status !== 'pending' && status !== 'blocked');

const sameStep = (one: Step, other: Step) => isDeepStrictEqual(one, other);

function refuseStarted(held: PlanJobStep, what: string): never {
  throw new RucherError(
    'INVALID_INPUT',
    `Step ${held.step.id} is ${held.status === 'pending' ? 'started' : held.status}: ${what}`,
  );
}

/** The held steps an amendment leaves as written; one continuing a changed step is not. */
export function keptSteps(
  held: readonly PlanJobStep[],
  next: readonly Step[],
): Map<string, PlanJobStep> {
  const before = new Map(held.map((one) => [one.step.id, one]));
  const written = new Map(next.map((step) => [step.id, step]));
  const unchanged = (id: string, seen = new Set<string>()): boolean => {
    const old = before.get(id);
    const now = written.get(id);
    if (!old || !now || seen.has(id) || !sameStep(old.written, now)) return false;
    seen.add(id);
    return started(old) || now.continue === undefined || unchanged(now.continue, seen);
  };
  return new Map([...before].filter(([id]) => unchanged(id)));
}

/** The job's steps that come from an approved plan, with the agent that wrote it. */
export function listPlannedIds(ctx: Ctx, job: number): { id: string; plan: number }[] {
  return (
    ctx.db
      .prepare(
        `SELECT id, json_extract(preset_def, '$.plan') AS plan FROM job_steps
         WHERE job = ? AND preset_def IS NOT NULL ORDER BY position`,
      )
      .all(job) as unknown as { id: string; plan: number }[]
  ).map(({ id, plan }) => ({ id, plan: Number(plan) }));
}

/**
 * What approving an agent's plan leaves beside it in the job: `replaced` are the steps not started
 * of the chain launched after that agent, which the plan takes the place of.
 */
export function stepsBesidePlan(
  ctx: Ctx,
  job: number,
  planAgent: number,
): { replaced: JobStep[]; others: JobStep[] } {
  const owners = new Map(
    (
      ctx.db
        .prepare(
          `SELECT id, json_extract(preset_def, '$.plan') AS plan FROM job_steps WHERE job = ?`,
        )
        .all(job) as unknown as { id: string; plan: number | null }[]
    ).map(({ id, plan }) => [id, plan === null ? null : Number(plan)]),
  );
  const rows = listJobSteps(ctx, job);
  const launched = rows.filter(({ step }) => owners.get(step.id) === null);
  const replaced = new Set<string>();
  for (const [at, own] of launched.entries()) {
    if (own.agentId !== planAgent) continue;
    const later = new Set(launched.slice(at + 1).map(({ step }) => step.id));
    for (const { step, status, agentId } of chainOf(launched, own.step.id)) {
      if (later.has(step.id) && status === 'pending' && agentId === null) replaced.add(step.id);
    }
  }
  return {
    replaced: rows.filter(({ step }) => replaced.has(step.id)),
    others: rows.filter(({ step }) => !replaced.has(step.id) && owners.get(step.id) !== planAgent),
  };
}

/**
 * Makes a job's steps those of a plan's approval: the first, or an amendment of it, which keeps
 * every started step as it is. All or nothing.
 */
export function setPlanSteps(
  ctx: Ctx,
  session: string,
  job: number,
  planAgent: number,
  next: readonly FrozenStep[],
): void {
  requireJob(ctx, session, job);
  const held = new Map(listPlanSteps(ctx, planAgent).map((one) => [one.step.id, one]));
  const kept = keptSteps(
    [...held.values()],
    next.map(({ written }) => written),
  );
  for (const before of held.values()) {
    if (started(before) && !kept.has(before.step.id)) {
      refuseStarted(before, 'it can no longer be changed or removed');
    }
  }
  const beside = stepsBesidePlan(ctx, job, planAgent);
  const others = beside.others.map(({ step }) => step);
  const steps = next.map((one) => {
    const { id, continue: from } = one.step;
    if (kept.has(id)) return { ...one, step: held.get(id)!.step };
    // A continued step runs as the agent it takes over was approved to.
    const source = from !== undefined && kept.has(from) ? held.get(from)!.step.run : undefined;
    return source ? { ...one, step: { ...one.step, run: { ...one.step.run, ...source } } } : one;
  });
  refuseSteps([
    ...readSteps(steps.map(({ step }) => step)).problems,
    ...stepClashes(
      others,
      steps.map(({ step }) => step),
    ),
  ]);
  const remove = ctx.db.prepare('DELETE FROM job_steps WHERE job = ? AND id = ?');
  const move = ctx.db.prepare('UPDATE job_steps SET position = ? WHERE job = ? AND id = ?');
  const insert = ctx.db.prepare(
    `INSERT INTO job_steps (job, id, position, definition, preset_def, kind_def, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const at = nowIso(ctx);
  transaction(ctx, () => {
    for (const id of held.keys()) if (!kept.has(id)) remove.run(job, id);
    for (const { step } of beside.replaced) remove.run(job, step.id);
    for (const [index, { id }] of others.entries()) move.run(index, job, id);
    for (const [index, { step, written, kindDef, preset, left, deliver }] of steps.entries()) {
      const position = others.length + index;
      if (kept.has(step.id)) move.run(position, job, step.id);
      else {
        insert.run(
          job,
          step.id,
          position,
          JSON.stringify(step),
          JSON.stringify({ plan: planAgent, written, preset, left, deliver }),
          JSON.stringify(kindDef),
          at,
        );
      }
    }
  });
}

/** Removes a plan's steps, refused once one of them has started. */
export function dropPlanSteps(ctx: Ctx, planAgent: number): void {
  const held = listPlanSteps(ctx, planAgent);
  const running = held.find(started);
  if (running) refuseStarted(running, 'one agent can no longer be given the whole plan');
  const remove = ctx.db.prepare('DELETE FROM job_steps WHERE job = ? AND id = ?');
  transaction(ctx, () => {
    for (const { job, step } of held) remove.run(job, step.id);
  });
}
