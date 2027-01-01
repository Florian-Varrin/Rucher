import {
  type Deliver,
  type Handover,
  HandoverSchema,
  type JobLead,
  RucherError,
} from '@rucher/protocol';
import { fromJsonColumn, type ProviderData, providerData, toJsonColumn } from './agent-json.ts';
import { type Ctx, nowIso } from './context.ts';

export type JobState = 'open' | 'closed';

export const JOB_TITLE_MAX = 40;

export interface Job {
  id: number;
  session: string;
  title: string;
  // Who leads it.
  owner: JobLead;
  // The words of the person that handed it over.
  handover: Handover | null;
  // Follows its agents and runs: triggers keep it.
  state: JobState;
  summary: string | null;
  deliver: Deliver | null;
  destination: ProviderData | null;
  createdAt: string;
  updatedAt: string;
}

interface JobRow {
  id: number;
  session: string;
  title: string;
  owner: JobLead;
  handover: string | null;
  state: JobState;
  summary: string | null;
  deliver: string | null;
  destination: string | null;
  created_at: string;
  updated_at: string;
}

function toJob(row: JobRow): Job {
  return {
    id: Number(row.id),
    session: row.session,
    title: row.title,
    owner: row.owner,
    handover: row.handover === null ? null : (JSON.parse(row.handover) as Handover),
    state: row.state,
    summary: row.summary,
    deliver: row.deliver === null ? null : (JSON.parse(row.deliver) as Deliver),
    destination: fromJsonColumn(providerData, row.destination),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function openJob(ctx: Ctx, session: string, title: string, destination?: ProviderData): Job {
  const trimmed = title.trim();
  if (!trimmed) throw new RucherError('INVALID_INPUT', 'A job needs its title');
  const at = nowIso(ctx);
  const result = ctx.db
    .prepare(
      `INSERT INTO jobs (session, title, destination, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(session, trimmed, toJsonColumn(providerData, destination, 'destination'), at, at);
  return requireJob(ctx, session, Number(result.lastInsertRowid));
}

export function requireJob(ctx: Ctx, session: string, id: number): Job {
  const row = ctx.db.prepare('SELECT * FROM jobs WHERE id = ? AND session = ?').get(id, session) as
    | JobRow
    | undefined;
  if (!row) throw new RucherError('JOB_NOT_FOUND', `No job ${id} in this session`);
  return toJob(row);
}

export function renameJob(ctx: Ctx, session: string, id: number, title: string): Job {
  const job = requireJob(ctx, session, id);
  const next = title.replace(/\s+/g, ' ').trim();
  if (!next) throw new RucherError('INVALID_INPUT', 'A job needs its title');
  if (next.length > JOB_TITLE_MAX) {
    throw new RucherError('INVALID_INPUT', `A job title has at most ${JOB_TITLE_MAX} characters`);
  }
  // It would read as a job's number.
  if (/^\d+$/.test(next)) throw new RucherError('INVALID_INPUT', 'A job title needs a word');
  if (next === job.title) return job;
  const taken = listJobs(ctx, session, 'open').some(
    (other) => other.id !== id && other.title.toLowerCase() === next.toLowerCase(),
  );
  if (taken) throw new RucherError('JOB_TITLE_TAKEN', `An open job is already named "${next}"`);
  ctx.db
    .prepare('UPDATE jobs SET title = ?, updated_at = ? WHERE id = ?')
    .run(next, nowIso(ctx), id);
  return requireJob(ctx, session, id);
}

export function updateJob(
  ctx: Ctx,
  session: string,
  id: number,
  update: {
    summary?: string | undefined;
    deliver?: Deliver | undefined;
    // null clears it.
    destination?: ProviderData | null | undefined;
  },
): Job {
  requireJob(ctx, session, id);
  ctx.db
    .prepare(
      `UPDATE jobs SET summary = COALESCE(?, summary), deliver = COALESCE(?, deliver),
         destination = CASE WHEN ? THEN ? ELSE destination END, updated_at = ? WHERE id = ?`,
    )
    .run(
      update.summary ?? null,
      update.deliver ? JSON.stringify(update.deliver) : null,
      update.destination === undefined ? 0 : 1,
      toJsonColumn(providerData, update.destination, 'destination'),
      nowIso(ctx),
      id,
    );
  return requireJob(ctx, session, id);
}

/** The job stays the same one; its open orchestrator leads it from now on. */
export function handJobToOrchestrator(
  ctx: Ctx,
  session: string,
  id: number,
  handover?: Handover,
): Job {
  requireOpenJob(ctx, session, id);
  const leader = ctx.db
    .prepare(
      `SELECT 1 FROM agents
       WHERE job = ? AND session = ? AND role = 'orchestrator' AND status != 'closed'`,
    )
    .get(id, session);
  if (!leader) throw new RucherError('INVALID_INPUT', `Job ${id} has no open orchestrator`);
  const parsed = HandoverSchema.optional().safeParse(handover);
  if (!parsed.success) {
    throw new RucherError('INVALID_INPUT', 'A handover needs the words and where they come from');
  }
  ctx.db
    .prepare(
      `UPDATE jobs SET owner = 'orchestrator', handover = COALESCE(?, handover), updated_at = ?
       WHERE id = ?`,
    )
    .run(handover ? JSON.stringify(handover) : null, nowIso(ctx), id);
  return requireJob(ctx, session, id);
}

/** Keeps who asked for a job that no orchestrator takes. */
export function noteHandover(ctx: Ctx, session: string, id: number, handover: Handover): void {
  requireJob(ctx, session, id);
  ctx.db
    .prepare('UPDATE jobs SET handover = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(HandoverSchema.parse(handover)), nowIso(ctx), id);
}

export function requireOpenJob(ctx: Ctx, session: string, id: number): Job {
  const job = requireJob(ctx, session, id);
  if (job.state !== 'open') {
    throw new RucherError('JOB_NOT_FOUND', `No open job ${id} in this session`);
  }
  return job;
}

/** The destinations of every job of every workspace: a repo can be shared. */
export function jobDestinations(ctx: Ctx): { destination: ProviderData; aimed: boolean }[] {
  const rows = ctx.db
    .prepare(
      `SELECT j.destination, j.state = 'open' AND s.archived_at IS NULL AS aimed
       FROM jobs j JOIN sessions s ON s.id = j.session WHERE j.destination IS NOT NULL`,
    )
    .all() as unknown as { destination: string; aimed: number }[];
  return rows.map(({ destination, aimed }) => ({
    destination: fromJsonColumn(providerData, destination)!,
    aimed: aimed === 1,
  }));
}

// A follow-up launch keeps a closed job: the insert trigger opens it again.
export function reopenJob(ctx: Ctx, session: string, id: number): Job {
  requireJob(ctx, session, id);
  ctx.db
    .prepare("UPDATE jobs SET state = 'open', updated_at = ? WHERE id = ? AND session = ?")
    .run(nowIso(ctx), id, session);
  return requireJob(ctx, session, id);
}

// Oldest first.
export function listJobs(ctx: Ctx, session: string, state?: JobState): Job[] {
  const rows = ctx.db
    .prepare(`SELECT * FROM jobs WHERE session = ?${state ? ' AND state = ?' : ''} ORDER BY id`)
    .all(session, ...(state ? [state] : [])) as unknown as JobRow[];
  return rows.map(toJob);
}
