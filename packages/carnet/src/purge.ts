import { transaction } from './db/transaction.ts';
import { type Ctx, nowIso } from './context.ts';
import { moveSessionSpecsToDetached } from './specs.ts';

export const DEFAULT_PURGE_DAYS = 3;
const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

export function purgeDays(value: string | undefined): number {
  const days = Number(value);
  return Number.isFinite(days) && days > 0 ? days : DEFAULT_PURGE_DAYS;
}

// Only sessions without agent events go: the agent journal is never deleted, lifecycle events are.
// A named session goes only when its last archive was by hand, never when age archived it.
const PURGEABLE = `
  workspace = ? AND id != ? AND last_active_at < ?
  AND pinned_at IS NULL AND COALESCE(unpinned_at, '') < ?
  AND NOT EXISTS (
    SELECT 1 FROM events WHERE events.session = sessions.id AND events.type NOT LIKE 'session.%'
  )
  AND (
    (archived_at IS NOT NULL AND (
      kind = 'temp'
      OR EXISTS (
        SELECT 1 FROM events WHERE events.session = sessions.id
          AND events.type = 'session.archived' AND events.at >= sessions.archived_at
      )
    ))
    OR (kind = 'temp' AND NOT EXISTS (SELECT 1 FROM agents WHERE agents.session = sessions.id))
  )`;

export function purgeSessions(ctx: Ctx, keepId: string, days: number): string[] {
  const cutoff = new Date(ctx.now().getTime() - days * DAY_MILLISECONDS).toISOString();
  return transaction(ctx, () => {
    const rows = ctx.db
      .prepare(`SELECT id FROM sessions WHERE ${PURGEABLE}`)
      .all(ctx.workspace, keepId, cutoff, cutoff) as unknown as { id: string }[];
    const ids = rows.map((row) => row.id);
    const at = nowIso(ctx);
    for (const id of ids) moveSessionSpecsToDetached(ctx.db, id, at);
    for (const table of [
      'table_items',
      'reference_docs',
      'decisions',
      'main_context',
      'launch_proposals',
      'agent_lines',
      'agents',
      'events',
    ]) {
      const statement = ctx.db.prepare(`DELETE FROM ${table} WHERE session = ?`);
      for (const id of ids) statement.run(id);
    }
    const orphan = ctx.db.prepare('UPDATE sessions SET parent_id = NULL WHERE parent_id = ?');
    for (const id of ids) orphan.run(id);
    const deleteSession = ctx.db.prepare('DELETE FROM sessions WHERE id = ?');
    for (const id of ids) deleteSession.run(id);
    return ids;
  });
}
