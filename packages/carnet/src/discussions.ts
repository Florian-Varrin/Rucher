import {
  type DiscussionItem,
  type DiscussionProposal,
  DiscussionProposalSchema,
} from '@rucher/protocol';
import { type Ctx, nowIso } from './context.ts';

export { DISCUSS, DISCUSSION_ITEMS, type DiscussionItem } from '@rucher/protocol';

export interface Discussion {
  id: number;
  agentId: number;
  agent: string;
  item: DiscussionItem;
  n: number;
  // Of the agent's findings or questions.
  total: number;
  openedAt: string;
  settledAt: string | null;
  proposal: DiscussionProposal | null;
  // The newest entry of the agent's transcript before the thread's first message.
  startedAtRef: string | null;
}

export interface SettledItem {
  n: number;
  outcome: string;
}

interface DiscussionRow {
  id: number;
  agent_id: number;
  agent: string;
  item: DiscussionItem;
  n: number;
  total: number;
  opened_at: string;
  settled_at: string | null;
  proposal: string | null;
  started_at_ref: string | null;
}

const SELECT_SQL = `SELECT d.id, d.agent_id, a.name AS agent, d.item, d.n, d.opened_at,
    d.settled_at, d.proposal, d.started_at_ref,
    CASE d.item
      WHEN 'finding' THEN (SELECT COUNT(*) FROM review_findings f WHERE f.agent_id = d.agent_id)
      ELSE (SELECT COUNT(*) FROM agent_questions q WHERE q.agent_id = d.agent_id)
    END AS total
  FROM discussions d JOIN agents a ON a.id = d.agent_id`;
const OPEN_SQL = `${SELECT_SQL} WHERE d.settled_at IS NULL AND a.status != 'closed'`;

function toDiscussion(row: DiscussionRow): Discussion {
  return {
    id: Number(row.id),
    agentId: Number(row.agent_id),
    agent: row.agent,
    item: row.item,
    n: row.n,
    total: Number(row.total),
    openedAt: row.opened_at,
    settledAt: row.settled_at,
    proposal:
      row.proposal === null ? null : DiscussionProposalSchema.parse(JSON.parse(row.proposal)),
    startedAtRef: row.started_at_ref,
  };
}

export function discussionById(ctx: Ctx, id: number): Discussion | undefined {
  const row = ctx.db.prepare(`${SELECT_SQL} WHERE d.id = ?`).get(id) as DiscussionRow | undefined;
  return row && toDiscussion(row);
}

export function setDiscussionProposal(ctx: Ctx, id: number, proposal: DiscussionProposal): void {
  ctx.db
    .prepare('UPDATE discussions SET proposal = ? WHERE id = ?')
    .run(JSON.stringify(proposal), id);
}

// A turn runs from the entry `startRef` of the agent's transcript to where the agent's next turn,
// in any thread, begins: `endRef` is that entry, null for the last turn. `endedAt` also bounds it,
// once its end was seen.
export interface DiscussionTurn {
  startRef: string;
  endRef: string | null;
  endedAt: string | null;
}

export function discussionTurns(ctx: Ctx, id: number): DiscussionTurn[] {
  const rows = ctx.db
    .prepare(
      `SELECT t.start_ref, t.ended_at,
         (SELECT n.start_ref FROM discussion_turns n JOIN discussions nd ON nd.id = n.discussion_id
          WHERE nd.agent_id = d.agent_id AND n.id > t.id ORDER BY n.id LIMIT 1) AS end_ref
       FROM discussion_turns t JOIN discussions d ON d.id = t.discussion_id
       WHERE t.discussion_id = ? ORDER BY t.id`,
    )
    .all(id) as unknown as {
    start_ref: string;
    end_ref: string | null;
    ended_at: string | null;
  }[];
  return rows.map((row) => ({
    startRef: row.start_ref,
    endRef: row.end_ref,
    endedAt: row.ended_at,
  }));
}

// `ref` is the newest entry of the agent's transcript before the turn's first message; the first
// turn of a thread also marks where the thread begins.
export function startDiscussionTurn(ctx: Ctx, id: number, ref: string): void {
  ctx.db
    .prepare('INSERT INTO discussion_turns (discussion_id, start_ref) VALUES (?, ?)')
    .run(id, ref);
  ctx.db
    .prepare('UPDATE discussions SET started_at_ref = ? WHERE id = ? AND started_at_ref IS NULL')
    .run(ref, id);
}

export function endDiscussionTurn(ctx: Ctx, id: number): void {
  ctx.db
    .prepare(
      `UPDATE discussion_turns SET ended_at = ? WHERE id =
         (SELECT max(id) FROM discussion_turns WHERE discussion_id = ?)`,
    )
    .run(ctx.now().toISOString(), id);
}

/** The agent's conversation is new: only the turn under way is in it, from its start. */
export function restartDiscussionTurns(ctx: Ctx, agentId: number): void {
  const own = '(SELECT id FROM discussions WHERE agent_id = ?1)';
  ctx.db
    .prepare(
      `DELETE FROM discussion_turns WHERE discussion_id IN ${own} AND (ended_at IS NOT NULL
         OR id < (SELECT max(id) FROM discussion_turns WHERE discussion_id IN ${own}))`,
    )
    .run(agentId);
  ctx.db
    .prepare(`UPDATE discussion_turns SET start_ref = '' WHERE discussion_id IN ${own}`)
    .run(agentId);
}

// Takes back the turn `startDiscussionTurn` recorded when its message never reached the agent.
export function undoDiscussionTurn(ctx: Ctx, id: number, ref: string): void {
  ctx.db
    .prepare(
      `DELETE FROM discussion_turns WHERE rowid =
         (SELECT max(rowid) FROM discussion_turns WHERE discussion_id = ? AND start_ref = ?)`,
    )
    .run(id, ref);
  ctx.db
    .prepare(
      `UPDATE discussions SET started_at_ref = NULL
       WHERE id = ? AND NOT EXISTS (SELECT 1 FROM discussion_turns WHERE discussion_id = ?)`,
    )
    .run(id, id);
}

export function openDiscussionsOf(ctx: Ctx, agentId: number): Discussion[] {
  const rows = ctx.db
    .prepare(`${OPEN_SQL} AND d.agent_id = ? ORDER BY d.id`)
    .all(agentId) as unknown as DiscussionRow[];
  return rows.map(toDiscussion);
}

export function openDiscussionsInSession(ctx: Ctx, session: string): Discussion[] {
  const rows = ctx.db
    .prepare(`${OPEN_SQL} AND a.session = ? ORDER BY d.id`)
    .all(session) as unknown as DiscussionRow[];
  return rows.map(toDiscussion);
}

// Opening an item already under discussion keeps that discussion.
export function openDiscussions(
  ctx: Ctx,
  agentId: number,
  item: DiscussionItem,
  numbers: readonly number[],
): void {
  const insert = ctx.db.prepare(
    `INSERT INTO discussions (agent_id, item, n, opened_at) VALUES (?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
  );
  const at = nowIso(ctx);
  for (const n of numbers) insert.run(agentId, item, n, at);
}

export function settleDiscussions(
  ctx: Ctx,
  agentId: number,
  item: DiscussionItem | null,
  settled: readonly SettledItem[] | null,
): void {
  const at = nowIso(ctx);
  if (settled === null) {
    ctx.db
      .prepare(
        `UPDATE discussions SET settled_at = ?, outcome = 'replaced'
         WHERE agent_id = ? AND settled_at IS NULL`,
      )
      .run(at, agentId);
    return;
  }
  const update = ctx.db.prepare(
    `UPDATE discussions SET settled_at = ?, outcome = ?
     WHERE agent_id = ? AND item = ? AND n = ? AND settled_at IS NULL`,
  );
  for (const { n, outcome } of settled) update.run(at, outcome, agentId, item, n);
}
