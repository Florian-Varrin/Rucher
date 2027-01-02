import { RucherError } from '@rucher/protocol';
import { mergeReferences } from './references.ts';
import { mergeSpecRows, moveSessionSpecsToDetached } from './specs.ts';
import type { DatabaseSync } from 'node:sqlite';
import { closeAgentsWhere } from './agents.ts';
import { type Ctx, nowIso } from './context.ts';
import { transaction } from './db/transaction.ts';
import { mergeRaiseSessions } from './raise-proposals.ts';
import { mergeTokenHolds } from './token-limits.ts';
import { requireSession, type Session } from './sessions.ts';

export interface MergeResult {
  session: Session;
  movedAgents: string[];
  closedAgents: string[];
  movedEvents: number;
  movedTable: boolean;
}

export interface AgentMergePlan {
  moved: string[];
  // Open in both sessions: the source's agent is closed, since a name is unique among open agents.
  closed: { id: number; name: string }[];
}

// Every agent follows its session, closed ones included, so none loses its history.
export function agentMergePlan(db: DatabaseSync, fromId: string, intoId: string): AgentMergePlan {
  const rows = db
    .prepare(
      `SELECT id, name, status != 'closed' AND EXISTS (
         SELECT 1 FROM agents other
         WHERE other.session = ? AND other.name = agents.name AND other.status != 'closed'
       ) AS collides
       FROM agents WHERE session = ? ORDER BY started_at, id`,
    )
    .all(intoId, fromId) as { id: number; name: string; collides: number }[];
  return {
    moved: [...new Set(rows.filter((row) => !row.collides).map((row) => row.name))],
    closed: rows
      .filter((row) => row.collides)
      .map((row) => ({ id: Number(row.id), name: row.name })),
  };
}

export function mergeSessions(ctx: Ctx, fromId: string, intoId: string): MergeResult {
  if (fromId === intoId) {
    throw new RucherError('SESSION_MERGE_INVALID', 'Cannot merge a session into itself');
  }
  const from = requireSession(ctx, fromId);
  const into = requireSession(ctx, intoId);
  const at = nowIso(ctx);
  const plan = agentMergePlan(ctx.db, fromId, intoId);
  return transaction(ctx, () => {
    for (const agent of plan.closed) closeAgentsWhere(ctx.db, 'id = ?', [agent.id], at);
    ctx.db
      .prepare('UPDATE agents SET session = ?, updated_at = ? WHERE session = ?')
      .run(intoId, at, fromId);
    // The merged queue goes out after the one already there.
    const { shift } = ctx.db
      .prepare(
        `SELECT (SELECT COALESCE(MAX(position), 0) FROM message_queue WHERE session = ?)
           - (SELECT COALESCE(MIN(position), 1) - 1 FROM message_queue WHERE session = ?) AS shift`,
      )
      .get(intoId, fromId) as { shift: number };
    ctx.db
      .prepare('UPDATE message_queue SET position = position + ? WHERE session = ?')
      .run(shift, fromId);
    for (const table of [
      'decisions',
      'main_context',
      'agent_lines',
      'jobs',
      'message_queue',
      'reply_lines',
      'passed_up',
      'permissions',
    ]) {
      ctx.db.prepare(`UPDATE ${table} SET session = ? WHERE session = ?`).run(intoId, fromId);
    }
    const held = new Set(
      (
        ctx.db
          .prepare(
            `SELECT name FROM agents WHERE session = ? AND status != 'closed'
             UNION
             SELECT json_extract(fields, '$.name') FROM launch_proposals
             WHERE session = ? AND status IN ('requested', 'ready')
               AND fields IS NOT NULL AND json_valid(fields)`,
          )
          .all(intoId, intoId) as { name: string | null }[]
      ).flatMap((row) => (row.name ? [row.name] : [])),
    );
    const moving = ctx.db
      .prepare(
        `SELECT id, CASE WHEN json_valid(fields) THEN json_extract(fields, '$.name') END AS name
         FROM launch_proposals
         WHERE session = ? AND status IN ('requested', 'ready')`,
      )
      .all(fromId) as { id: number; name: string | null }[];
    for (const proposal of moving) {
      if (proposal.name && held.has(proposal.name)) {
        ctx.db
          .prepare(`UPDATE launch_proposals SET status = 'dismissed', updated_at = ? WHERE id = ?`)
          .run(at, proposal.id);
      } else if (proposal.name) held.add(proposal.name);
    }
    ctx.db.prepare('UPDATE launch_proposals SET session = ? WHERE session = ?').run(intoId, fromId);
    mergeReferences(ctx, fromId, intoId, at);
    mergeTokenHolds(ctx, fromId, intoId);
    mergeRaiseSessions(ctx, fromId, intoId);
    // An archived session holds no folder.
    if (into.archivedAt !== null) moveSessionSpecsToDetached(ctx.db, fromId, at);
    mergeSpecRows(ctx, fromId, intoId);
    const movedEvents = Number(
      ctx.db
        .prepare("UPDATE events SET session = ? WHERE session = ? AND type != 'session.archived'")
        .run(intoId, fromId).changes,
    );
    const intoHasTable =
      ctx.db.prepare('SELECT 1 FROM table_items WHERE session = ?').get(intoId) !== undefined;
    const movedTable =
      !intoHasTable &&
      Number(
        ctx.db.prepare('UPDATE table_items SET session = ? WHERE session = ?').run(intoId, fromId)
          .changes,
      ) > 0;
    ctx.db.prepare('DELETE FROM table_items WHERE session = ?').run(fromId);
    const keepName = into.name === null && from.name !== null;
    ctx.db
      .prepare(
        "UPDATE sessions SET status = 'idle', archived_at = ?, kind = 'temp', name = NULL, turn = NULL, turn_started_at = NULL, pinned_at = NULL, last_active_at = ? WHERE id = ?",
      )
      .run(at, at, fromId);
    ctx.db
      .prepare(
        `UPDATE sessions
         SET name = COALESCE(?, name), purpose = COALESCE(purpose, ?), last_active_at = ?,
             chosen_age = NULL, chosen_age_at = NULL,
             pinned_at = CASE WHEN archived_at IS NULL THEN COALESCE(pinned_at, ?) END,
             kind = CASE WHEN ? THEN ? ELSE kind END
         WHERE id = ?`,
      )
      .run(
        keepName ? from.name : null,
        from.purpose,
        at,
        from.pinnedAt,
        keepName ? 1 : 0,
        from.kind,
        intoId,
      );
    return {
      session: requireSession(ctx, intoId),
      movedAgents: plan.moved,
      closedAgents: plan.closed.map((agent) => agent.name),
      movedEvents,
      movedTable,
    };
  });
}
