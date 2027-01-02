import { type Ctx, nowIso } from './context.ts';
import { logEvent } from './events.ts';
import { transaction } from './db/transaction.ts';
import { requireJob } from './jobs.ts';
import { listJobSteps } from './job-steps.ts';
import { RucherError, type Step } from '@rucher/protocol';
import { type Agent, getAgentById } from './agents.ts';
import { isVerify } from './end-steps.ts';
import { findingsOf } from './findings.ts';
import { verifyHolding } from './verify.ts';

// What the steps of an approved plan are started by, kept in the session's journal.

function payloads(ctx: Ctx, session: string, type: string, job: number): unknown[] {
  const rows = ctx.db
    .prepare(
      `SELECT payload FROM events
       WHERE session = ? AND type = ? AND json_extract(payload, '$.job') = ? ORDER BY id`,
    )
    .all(session, type, job) as unknown as { payload: string }[];
  return rows.map((row) => JSON.parse(row.payload) as unknown);
}

// Set on a hold the job's own orchestrator made: any other is a person's.
export interface JobHold {
  at: string;
  by?: 'orchestrator' | undefined;
}

export function jobHold(ctx: Ctx, session: string, job: number): JobHold | undefined {
  const last = ctx.db
    .prepare(
      `SELECT type, at, json_extract(payload, '$.by') AS by FROM events
         WHERE session = ? AND type IN ('job_held', 'job_resumed')
         AND json_extract(payload, '$.job') = ? ORDER BY id DESC LIMIT 1`,
    )
    .get(session, job) as { type: string; at: string; by: 'orchestrator' | null } | undefined;
  return last?.type === 'job_held' ? { at: last.at, by: last.by ?? undefined } : undefined;
}

export const isJobHeld = (ctx: Ctx, session: string, job: number): boolean =>
  jobHold(ctx, session, job) !== undefined;

/** Stops, or lets go on, the steps of a job that nobody started. */
export function holdJob(
  ctx: Ctx,
  session: string,
  job: number,
  held: boolean,
  by?: 'orchestrator',
): void {
  requireJob(ctx, session, job);
  transaction(ctx, () => {
    const now = jobHold(ctx, session, job);
    // A person's stop takes over an orchestrator's, never the other way.
    if (held ? now && (by || !now.by) : !now) return;
    const type = held ? 'job_held' : 'job_resumed';
    logEvent(ctx, session, { type, payload: { job, ...(by ? { by } : {}) } });
  });
}

export function confirmedSteps(ctx: Ctx, session: string, job: number): Set<string> {
  return new Set(
    payloads(ctx, session, 'steps_confirmed', job).flatMap(
      (payload) => (payload as { steps: string[] }).steps,
    ),
  );
}

export function confirmSteps(
  ctx: Ctx,
  session: string,
  job: number,
  steps: readonly string[],
): void {
  if (steps.length === 0) return;
  logEvent(ctx, session, { type: 'steps_confirmed', payload: { job, steps } });
}

/** What moved in a job, as its thread tells it. */
export interface JobMove {
  job: number;
  step?: string | undefined;
  agent?: string | undefined;
  text: string;
}

export type StoredJobMove = JobMove & { id: string; at: string };

// Kept without the agent's columns: what reads an agent's events is about its work.
export function logJobMove(ctx: Ctx, session: string, move: JobMove): StoredJobMove {
  const { id, at } = logEvent(ctx, session, { type: 'job_move', payload: move });
  return { ...move, id: `move-${id}`, at };
}

/** A session's moves, oldest first. */
export function listJobMoves(ctx: Ctx, session: string): StoredJobMove[] {
  const rows = ctx.db
    .prepare(
      `SELECT id, at, payload FROM events WHERE session = ? AND type = 'job_move' ORDER BY id`,
    )
    .all(session) as unknown as { id: number; at: string; payload: string }[];
  return rows.map(({ id, at, payload }) => ({
    ...(JSON.parse(payload) as JobMove),
    id: `move-${id}`,
    at,
  }));
}

export function lastJobMoves(ctx: Ctx, session: string): Map<number, number> {
  const rows = ctx.db
    .prepare(
      `SELECT json_extract(payload, '$.job') AS job, MAX(id) AS id FROM events
       WHERE session = ? AND type = 'job_move' GROUP BY job`,
    )
    .all(session) as unknown as { job: number; id: number }[];
  return new Map(rows.map(({ job, id }) => [Number(job), Number(id)]));
}

/** The jobs of a session that hold steps, whoever wrote them. */
export function listSteppedJobs(ctx: Ctx, session: string): number[] {
  const rows = ctx.db
    .prepare(
      `SELECT id FROM jobs WHERE session = ?
         AND EXISTS (SELECT 1 FROM job_steps WHERE job = jobs.id) ORDER BY id`,
    )
    .all(session) as unknown as { id: number }[];
  return rows.map(({ id }) => Number(id));
}

export function listSteppedSessions(ctx: Ctx): string[] {
  const rows = ctx.db
    .prepare(
      `SELECT DISTINCT session FROM jobs
       WHERE EXISTS (SELECT 1 FROM job_steps WHERE job = jobs.id)`,
    )
    .all() as unknown as { session: string }[];
  return rows.map(({ session }) => session);
}

/** How a job was last looked at: what moves next is told against it. */
export interface JobSeen {
  job: number;
  // The job had ended: nothing more of it is told.
  ended: boolean;
  snapshot: string;
}

export function listJobsSeen(ctx: Ctx, session: string): Map<number, JobSeen & { at: string }> {
  const rows = ctx.db
    .prepare(`SELECT at, payload FROM events WHERE session = ? AND type = 'job_seen'`)
    .all(session) as unknown as { at: string; payload: string }[];
  return new Map(
    rows.map(({ at, payload }) => {
      const seen = JSON.parse(payload) as JobSeen;
      return [seen.job, { ...seen, at }];
    }),
  );
}

// One row per job, written over.
export function keepJobSeen(ctx: Ctx, session: string, seen: JobSeen): void {
  const { changes } = ctx.db
    .prepare(
      `UPDATE events SET at = ?, payload = ?
       WHERE session = ? AND type = 'job_seen' AND json_extract(payload, '$.job') = ?`,
    )
    .run(nowIso(ctx), JSON.stringify(seen), session, seen.job);
  if (!changes) logEvent(ctx, session, { type: 'job_seen', payload: seen });
}

/** Why a step could not start, as last said. */
export function stepHoldReason(
  ctx: Ctx,
  session: string,
  job: number,
  step: string,
): string | undefined {
  const found = payloads(ctx, session, 'step_held', job)
    .map((payload) => payload as { step: string; reason: string })
    .findLast((payload) => payload.step === step);
  return found?.reason;
}

export function stepRestarted(ctx: Ctx, session: string, job: number, step: string): boolean {
  return payloads(ctx, session, 'step_restarted', job).some(
    (payload) => (payload as { step: string }).step === step,
  );
}

/** The agents that did a step before it was started again. */
export function formerStepAgents(ctx: Ctx, session: string, job: number, step: string): number[] {
  return payloads(ctx, session, 'step_restarted', job)
    .map((payload) => payload as { step: string; agent?: number | null })
    .flatMap((payload) => (payload.step === step && payload.agent ? [payload.agent] : []));
}

/** A step nobody started is set aside, with why. False when it was no longer to start. */
export function blockStep(
  ctx: Ctx,
  session: string,
  job: number,
  step: string,
  reason: string,
): boolean {
  requireJob(ctx, session, job);
  return transaction(ctx, () => {
    const { changes } = ctx.db
      .prepare(
        `UPDATE job_steps SET status = 'blocked', updated_at = ?
         WHERE job = ? AND id = ? AND status = 'pending' AND agent_id IS NULL`,
      )
      .run(nowIso(ctx), job, step);
    if (!changes) return false;
    logEvent(ctx, session, { type: 'step_held', payload: { job, step, reason } });
    return true;
  });
}

/** Whether a step is done by a verify that has not passed: what follows it still waits. */
export function verifyHolds(ctx: Ctx, step: Step, agent: Agent | undefined): boolean {
  return (
    !!agent &&
    !step.loop &&
    isVerify(agent) &&
    verifyHolding(findingsOf(ctx, agent.id), agent.doneAt).length > 0
  );
}

// The status of a step and whether an open agent does it.
function stepAt(ctx: Ctx, job: number, step: string) {
  const row = listJobSteps(ctx, job).find((one) => one.step.id === step);
  if (!row) throw new RucherError('INVALID_INPUT', `Job ${job} has no step ${step}`);
  const open = ctx.db
    .prepare("SELECT name FROM agents WHERE id = ? AND status != 'closed'")
    .get(row.agentId) as { name: string } | undefined;
  const held = row.agentId !== null && verifyHolds(ctx, row.step, getAgentById(ctx, row.agentId));
  return { status: row.status, agentId: row.agentId, agent: open?.name, held };
}

/** A blocked step is to start again, by another agent. */
export function restartStep(ctx: Ctx, session: string, job: number, step: string): void {
  requireJob(ctx, session, job);
  transaction(ctx, () => {
    const { status, agentId } = stepAt(ctx, job, step);
    if (status !== 'blocked') {
      throw new RucherError(
        'INVALID_STATUS',
        `Step ${step} is ${status}: only a blocked one starts again`,
      );
    }
    ctx.db
      .prepare(
        `UPDATE job_steps SET status = 'pending', agent_id = NULL, updated_at = ?
         WHERE job = ? AND id = ?`,
      )
      .run(nowIso(ctx), job, step);
    logEvent(ctx, session, { type: 'step_restarted', payload: { job, step, agent: agentId } });
  });
}

/** A step is to be done once more, by a new agent. */
export function rerunStep(ctx: Ctx, session: string, job: number, step: string): void {
  requireJob(ctx, session, job);
  transaction(ctx, () => {
    const { agentId } = stepAt(ctx, job, step);
    ctx.db
      .prepare(
        `UPDATE job_steps SET status = 'pending', agent_id = NULL, updated_at = ?
         WHERE job = ? AND id = ?`,
      )
      .run(nowIso(ctx), job, step);
    logEvent(ctx, session, { type: 'step_restarted', payload: { job, step, agent: agentId } });
  });
}

/** The user takes what a step handed in, its agent staying open. */
export function acceptStep(ctx: Ctx, session: string, job: number, step: string): void {
  requireJob(ctx, session, job);
  const { changes } = ctx.db
    .prepare(
      `UPDATE job_steps SET status = 'done', updated_at = ?
       WHERE job = ? AND id = ? AND status = 'handed-in'`,
    )
    .run(nowIso(ctx), job, step);
  if (!changes) throw new RucherError('INVALID_STATUS', `Step ${step} has nothing to accept`);
}

export function requireSkippable(ctx: Ctx, job: number, step: string): void {
  const { status, agent, held } = stepAt(ctx, job, step);
  if (status === 'skipped' || (['applied', 'done'].includes(status) && !held)) {
    throw new RucherError('INVALID_STATUS', `Step ${step} is ${status}`);
  }
  if (agent) {
    throw new RucherError('INVALID_STATUS', `Step ${step} is ${agent}'s: close it first`);
  }
}

/** The steps waiting on this one go on without it. */
export function skipStep(ctx: Ctx, session: string, job: number, step: string): void {
  requireJob(ctx, session, job);
  transaction(ctx, () => {
    requireSkippable(ctx, job, step);
    ctx.db
      .prepare(`UPDATE job_steps SET status = 'skipped', updated_at = ? WHERE job = ? AND id = ?`)
      .run(nowIso(ctx), job, step);
    logEvent(ctx, session, { type: 'step_skipped', payload: { job, step } });
  });
}
