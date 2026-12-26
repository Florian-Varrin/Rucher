import { readSteps, RucherError, type Step, type StepStatus } from '@rucher/protocol';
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
  const taken = new Set(kept.map(({ id }) => id));
  for (const { id } of steps) {
    if (taken.has(id)) problems.push({ step: id, field: 'id', message: 'is used twice' });
  }
  problems.push(...loopProblems([...kept, ...steps]));
  if (problems.length > 0) {
    const lines = problems.map(({ step, field, message }) => `${step} ${field}: ${message}`);
    throw new RucherError('INVALID_INPUT', `Steps refused. ${lines.join('; ')}`);
  }
  const insert = ctx.db.prepare(
    `INSERT INTO job_steps (job, id, position, definition, updated_at) VALUES (?, ?, ?, ?, ?)`,
  );
  const at = nowIso(ctx);
  transaction(ctx, () => {
    for (const [index, step] of steps.entries()) {
      insert.run(job, step.id, taken.size + index, JSON.stringify(step), at);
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
