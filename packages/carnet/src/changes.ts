import type { DatabaseSync } from 'node:sqlite';
import type { Ctx } from './context.ts';
import type { ChangeEntity } from './db/changes-schema.ts';

export const CHANGES_KEEP_DAYS = 7;
export const CHANGES_PAGE = 500;
const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

export type { ChangeEntity };

export type ChangeOp = 'insert' | 'update' | 'delete';

export interface Change {
  seq: number;
  at: string;
  workspace: string | null;
  session: string | null;
  entity: ChangeEntity;
  id: string;
  op: ChangeOp;
  payload: Record<string, unknown> | null;
}

interface ChangeRow {
  seq: number;
  at: string;
  workspace: string | null;
  session: string | null;
  entity: ChangeEntity;
  id: string;
  op: ChangeOp;
  payload: string | null;
}

function toChange(row: ChangeRow): Change {
  return {
    seq: Number(row.seq),
    at: row.at,
    workspace: row.workspace,
    session: row.session,
    entity: row.entity,
    id: row.id,
    op: row.op,
    payload: row.payload === null ? null : (JSON.parse(row.payload) as Record<string, unknown>),
  };
}

function pageSize(limit: number | undefined): number {
  return limit !== undefined && Number.isInteger(limit) && limit > 0
    ? Math.min(limit, CHANGES_PAGE)
    : CHANGES_PAGE;
}

/** A null workspace reads every workspace: the store's view. */
export function readChanges(
  db: DatabaseSync,
  workspace: string | null,
  since: number,
  limit?: number,
): Change[] {
  const rows = (workspace === null
    ? db
        .prepare('SELECT * FROM changes WHERE seq > ? ORDER BY seq LIMIT ?')
        .all(since, pageSize(limit))
    : db
        .prepare('SELECT * FROM changes WHERE workspace = ? AND seq > ? ORDER BY seq LIMIT ?')
        .all(workspace, since, pageSize(limit))) as unknown as ChangeRow[];
  return rows.map(toChange);
}

export function changesSince(ctx: Ctx, since: number, limit?: number): Change[] {
  return readChanges(ctx.db, ctx.workspace, since, limit);
}

export function lastSeq(ctx: Ctx): number {
  const row = (
    ctx.workspace === null
      ? ctx.db.prepare('SELECT MAX(seq) AS seq FROM changes').get()
      : ctx.db.prepare('SELECT MAX(seq) AS seq FROM changes WHERE workspace = ?').get(ctx.workspace)
  ) as { seq: number | null };
  return Number(row.seq ?? 0);
}

// The first seq still kept: a reader behind it has missed purged changes.
export function oldestSeq(ctx: Ctx): number | null {
  const row = ctx.db.prepare('SELECT MIN(seq) AS seq FROM changes').get() as { seq: number | null };
  return row.seq === null ? null : Number(row.seq);
}

// Retention is by age only, across every workspace.
export function purgeChanges(ctx: Ctx, olderThanDays = CHANGES_KEEP_DAYS): number {
  const cutoff = new Date(ctx.now().getTime() - olderThanDays * DAY_MILLISECONDS).toISOString();
  return Number(ctx.db.prepare('DELETE FROM changes WHERE at < ?').run(cutoff).changes);
}
