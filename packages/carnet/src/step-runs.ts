import { type ChainLink, chainStepId, type Step, type StepStatus } from '@rucher/protocol';
import type { Agent } from './agents.ts';
import { type Ctx, nowIso } from './context.ts';
import { transaction } from './db/transaction.ts';
import { chainOf, type JobStep, listJobSteps, updateJobStep } from './job-steps.ts';

// running: its current agent works or waits for its gesture; looping: a loop step sent work back
// and waits for the source to finish; done: its last step closed; left: it stopped before.
export type ChainStatus = 'running' | 'looping' | 'done' | 'left';

/** A chain of a job's steps; its id is the job's number. */
export interface StepChain {
  id: number;
  session: string;
  name: string;
  steps: ChainLink[];
  stepIndex: number;
  agentId: number | null;
  // Rounds of the current step's loop already sent back.
  reviewRounds: number;
  status: ChainStatus;
  // The id of its current step.
  step: string;
  // What its current loop sent back is not handed in again.
  reworking: boolean;
}

export function isOpenChain(chain: Pick<StepChain, 'status'>): boolean {
  return chain.status === 'running' || chain.status === 'looping';
}

export interface StepPlace {
  run: StepChain;
  index: number;
}

const SETTLED: ReadonlySet<StepStatus> = new Set(['done', 'skipped']);

const NAMED_KINDS = 2;

/** Short, since a chain's name shows in the lines: the first kinds, then how many more. */
export function chainName(kinds: readonly string[]): string {
  const rest = kinds.length - NAMED_KINDS;
  return kinds.slice(0, NAMED_KINDS).join('-') + (rest > 0 ? `-plus${rest}` : '');
}

function chainLink({ step }: JobStep, index: number): ChainLink {
  const { loop } = step;
  return {
    kind: step.kind ?? step.preset!,
    ...(index > 0 ? { via: step.continue === undefined ? 'spawn' : 'promote' } : {}),
    ...(step.mode ? { mode: step.mode } : {}),
    ...(step.run ? { run: step.run } : {}),
    ...(loop
      ? {
          loop: {
            back: 'resume source',
            ...(loop.rounds === undefined ? {} : { rounds: loop.rounds }),
            ...(loop.exhausted === undefined ? {} : { exhausted: loop.exhausted }),
          },
        }
      : {}),
  };
}

function blockedOnBack(ctx: Ctx, rows: readonly JobStep[], looping: JobStep): boolean {
  if (!looping.step.loop || looping.round === 0 || looping.agentId === null) return false;
  const back = rows.find(({ step }) => step.id === looping.step.loop!.back);
  if (back?.agentId == null) return false;
  return !!ctx.db
    .prepare(
      `SELECT 1 FROM agents AS looper JOIN agents AS back ON back.id = ?
       WHERE looper.id = ? AND looper.status != 'closed' AND looper.blocked_on = back.name`,
    )
    .get(back.agentId, looping.agentId);
}

// Its loop sent a round, and the step it sends back to has not handed in since.
function reworking(rows: readonly JobStep[], looping: JobStep): boolean {
  return (
    looping.round > 0 &&
    rows.some(({ step, status }) => step.id === looping.step.loop?.back && status === 'running')
  );
}

function isClosed(ctx: Ctx, agentId: number | null): boolean {
  return !!ctx.db.prepare("SELECT 1 FROM agents WHERE id = ? AND status = 'closed'").get(agentId);
}

// The steps of a plan branch and join, so a chain there is one loop and what continues it.
function planUnit(ctx: Ctx, job: number, rows: readonly JobStep[], id: string): JobStep[] {
  const step = rows.find((row) => row.step.id === id)!;
  const loopers = rows.filter((row) => row.step.loop?.back === id);
  const looper = step.step.loop
    ? step
    : (loopers.find((row) => row.agentId !== null && !SETTLED.has(row.status)) ??
      loopers.find((row) => !SETTLED.has(row.status)) ??
      loopers.at(-1));
  const back = looper && rows.find((row) => row.step.id === looper.step.loop!.back);
  const unit = looper && back ? [back, looper] : [step];
  const next = rows.find((row) => row.step.continue === unit.at(-1)!.step.id);
  return next ? [...unit, next] : unit;
}

function isPlanStep(ctx: Ctx, job: number, id: string): boolean {
  return !!ctx.db
    .prepare('SELECT 1 FROM job_steps WHERE job = ? AND id = ? AND preset_def IS NOT NULL')
    .get(job, id);
}

function chainAt(ctx: Ctx, session: string, job: number, id: string): StepPlace {
  const all = listJobSteps(ctx, job);
  const rows = isPlanStep(ctx, job, id) ? planUnit(ctx, job, all, id) : chainOf(all, id);
  const steps = rows.map(chainLink);
  const started = rows.findLastIndex((row) => row.agentId !== null);
  const current = rows[Math.max(started, 0)]!;
  // It ends with its current step, once no step is left to start.
  const finished =
    SETTLED.has(current.status) || (current.status === 'applied' && isClosed(ctx, current.agentId));
  const goesOn = !finished || rows.some((row) => row.status === 'pending');
  const left = current.status === 'skipped' && current !== rows.at(-1);
  const status = blockedOnBack(ctx, rows, current)
    ? 'looping'
    : goesOn
      ? 'running'
      : left
        ? 'left'
        : 'done';
  return {
    index: rows.findIndex(({ step }) => step.id === id),
    run: {
      step: current.step.id,
      reworking: reworking(rows, current),
      id: job,
      session,
      name: chainName(steps.map((step) => step.kind)),
      steps,
      stepIndex: Math.max(started, 0),
      agentId: current.agentId,
      reviewRounds: current.round,
      status,
    },
  };
}

/** The step an agent does, in its chain; none once an open agent has left its steps. */
export function stepPlaceOf(
  ctx: Ctx,
  agent: Pick<Agent, 'id' | 'session' | 'status'>,
): StepPlace | undefined {
  const row = ctx.db
    .prepare(
      `SELECT job, id, status FROM job_steps WHERE agent_id = ?
       ORDER BY status IN ('done', 'skipped'), position DESC LIMIT 1`,
    )
    .get(agent.id) as { job: number; id: string; status: StepStatus } | undefined;
  if (!row) return undefined;
  // Past a later step of its own: it took over the work of an earlier one, out of the chain.
  const moved = ctx.db
    .prepare(
      `SELECT 1 FROM job_steps AS kept JOIN job_steps AS past ON past.job = kept.job
         AND past.agent_id = kept.agent_id AND past.position > kept.position
       WHERE kept.job = ? AND kept.id = ?`,
    )
    .get(row.job, row.id);
  if (agent.status !== 'closed' && (moved || SETTLED.has(row.status))) return undefined;
  return chainAt(ctx, agent.session, Number(row.job), row.id);
}

export interface PendingStep {
  job: number;
  id: string;
  // The agent whose step comes before, none for a plan's first step.
  previousId?: number | undefined;
  // Its place in the chain the launch takes.
  place: StepPlace;
  // The agent before, while its loop goes on: the step waits for it.
  loopingAgent?: string | undefined;
}

function loopingAgent(ctx: Ctx, rows: readonly JobStep[], row: JobStep): string | undefined {
  if (!blockedOnBack(ctx, rows, row) && !reworking(rows, row)) return undefined;
  const agent = ctx.db
    .prepare("SELECT name FROM agents WHERE id = ? AND status != 'closed'")
    .get(row.agentId) as { name: string } | undefined;
  return agent?.name;
}

// Whether a reader of `main` may take the step: no work of the agent before is left unread.
function readsMain(ctx: Ctx, step: Step, previousId: number): boolean {
  return !!ctx.db
    .prepare(
      `SELECT 1 FROM agents WHERE id = ?
         AND (status = 'closed' OR (? AND isolated_space IS NULL))`,
    )
    .get(previousId, step.loop ? 0 : 1);
}

/**
 * The step of a job a new agent of this kind would do: nobody started it, and the one it starts
 * from handed in. With a target, that one's agent is the target.
 */
export function pendingStepFor(
  ctx: Ctx,
  session: string,
  job: number,
  kind: string,
  target: string | undefined,
): PendingStep | undefined {
  const rows = listJobSteps(ctx, job);
  let waiting: PendingStep | undefined;
  for (const { step, status, agentId } of rows) {
    if (step.kind !== kind || step.continue !== undefined) continue;
    if (status !== 'pending' && status !== 'blocked') continue;
    // A step whose agent was closed is taken like one no agent had.
    const dropped = status === 'blocked' && isPlanStep(ctx, job, step.id) && isClosed(ctx, agentId);
    if (agentId !== null && !dropped) continue;
    const before = step.loop?.back ?? step.target ?? step.deps?.[0];
    const previous = rows.find((row) => row.step.id === before);
    if (!previous) {
      if (before !== undefined || target !== undefined || !isPlanStep(ctx, job, step.id)) continue;
      return { job, id: step.id, place: chainAt(ctx, session, job, step.id) };
    }
    if (previous.agentId === null) continue;
    if (!['handed-in', 'applied', 'done'].includes(previous.status)) continue;
    // `main[:<range>]` names no agent.
    if (target !== undefined && /^main(:|$)/.test(target)) {
      if (!readsMain(ctx, step, previous.agentId)) continue;
    } else if (target !== undefined) {
      const named = ctx.db
        .prepare('SELECT 1 FROM agents WHERE id = ? AND session = ? AND name = ?')
        .get(previous.agentId, session, target);
      if (!named) continue;
    }
    const found: PendingStep = {
      job,
      id: step.id,
      previousId: previous.agentId,
      place: chainAt(ctx, session, job, step.id),
      loopingAgent: loopingAgent(ctx, rows, previous),
    };
    if (found.loopingAgent === undefined) return found;
    waiting ??= found;
  }
  return waiting;
}

/** A round goes out: the step the loop sends back to is at work again. */
export function sendStepRound(
  ctx: Ctx,
  session: string,
  job: number,
  id: string,
  round: number,
): void {
  const back = listJobSteps(ctx, job).find(({ step }) => step.id === id)?.step.loop?.back;
  updateJobStep(ctx, session, job, id, { round });
  if (back !== undefined) updateJobStep(ctx, session, job, back, { status: 'running' });
}

/** An agent takes a step of a job. */
export function bindStep(ctx: Ctx, job: number, id: string, agentId: number): void {
  ctx.db
    .prepare(
      `UPDATE job_steps SET status = 'running', agent_id = ?, updated_at = ?
       WHERE job = ? AND id = ?`,
    )
    .run(agentId, nowIso(ctx), job, id);
}

/**
 * Appends the steps a launch's chain fixes, the agent doing the first. Their refs are each
 * other's, so they are taken as written.
 */
export function addChain(
  ctx: Ctx,
  job: number,
  steps: (ids: readonly string[]) => Step[],
  count: number,
  agentId: number,
): void {
  const taken = new Set(listJobSteps(ctx, job).map(({ step }) => step.id));
  const ids: string[] = [];
  for (let n = 1; ids.length < count; n += 1) {
    if (!taken.has(chainStepId(n))) ids.push(chainStepId(n));
  }
  const insert = ctx.db.prepare(
    `INSERT INTO job_steps (job, id, position, definition, updated_at) VALUES (?, ?, ?, ?, ?)`,
  );
  const at = nowIso(ctx);
  transaction(ctx, () => {
    for (const [index, step] of steps(ids).entries()) {
      insert.run(job, step.id, taken.size + index, JSON.stringify(step), at);
    }
    bindStep(ctx, job, ids[0]!, agentId);
  });
}

/**
 * Target name → the open agent that loops with it: the one doing a step with a loop, from its start
 * to the end of its step.
 */
export function stepHolds(ctx: Ctx, agents: readonly Agent[]): Map<string, Agent> {
  const held = new Map<string, Agent>();
  if (agents.length === 0) return held;
  const rows = ctx.db
    .prepare(
      `SELECT job_steps.agent_id AS id FROM job_steps JOIN agents ON agents.id = job_steps.agent_id
       WHERE agents.session = ? AND job_steps.status NOT IN ('done', 'skipped')
         AND json_extract(job_steps.definition, '$.loop') IS NOT NULL`,
    )
    .all(agents[0]!.session) as unknown as { id: number }[];
  for (const { id } of rows) {
    const looper = agents.find((agent) => agent.id === Number(id) && agent.status !== 'closed');
    const target = looper?.target && agents.find((agent) => agent.name === looper.target);
    if (looper && target && target.status !== 'closed') held.set(target.name, looper);
  }
  return held;
}
