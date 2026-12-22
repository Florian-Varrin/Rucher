import { RucherError } from '@rucher/protocol';
import { type Ctx, nowIso } from './context.ts';

export type JobState = 'open' | 'closed';

export interface Job {
  id: number;
  session: string;
  title: string;
  owner: 'session';
  // Follows its agents and runs: triggers keep it.
  state: JobState;
  createdAt: string;
  updatedAt: string;
}

interface JobRow {
  id: number;
  session: string;
  title: string;
  owner: 'session';
  state: JobState;
  created_at: string;
  updated_at: string;
}

function toJob(row: JobRow): Job {
  return {
    id: Number(row.id),
    session: row.session,
    title: row.title,
    owner: row.owner,
    state: row.state,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function openJob(ctx: Ctx, session: string, title: string): Job {
  const trimmed = title.trim();
  if (!trimmed) throw new RucherError('INVALID_INPUT', 'A job needs its title');
  const at = nowIso(ctx);
  const result = ctx.db
    .prepare('INSERT INTO jobs (session, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run(session, trimmed, at, at);
  return requireJob(ctx, session, Number(result.lastInsertRowid));
}

export function requireJob(ctx: Ctx, session: string, id: number): Job {
  const row = ctx.db.prepare('SELECT * FROM jobs WHERE id = ? AND session = ?').get(id, session) as
    | JobRow
    | undefined;
  if (!row) throw new RucherError('JOB_NOT_FOUND', `No job ${id} in this session`);
  return toJob(row);
}

// Oldest first.
export function listJobs(ctx: Ctx, session: string, state?: JobState): Job[] {
  const rows = ctx.db
    .prepare(`SELECT * FROM jobs WHERE session = ?${state ? ' AND state = ?' : ''} ORDER BY id`)
    .all(session, ...(state ? [state] : [])) as unknown as JobRow[];
  return rows.map(toJob);
}
