import { type Ctx, nowIso } from './context.ts';

export const DISCUSSION_ITEMS = ['finding', 'question'] as const;
export type DiscussionItem = (typeof DISCUSSION_ITEMS)[number];

// The decision or answer that opens a discussion instead of settling the item.
export const DISCUSS = 'discuss';

export interface Discussion {
  id: number;
  agentId: number;
  agent: string;
  item: DiscussionItem;
  n: number;
  // Of the agent's findings or questions.
  total: number;
  openedAt: string;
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
}

const OPEN_SQL = `SELECT d.id, d.agent_id, a.name AS agent, d.item, d.n, d.opened_at,
    CASE d.item
      WHEN 'finding' THEN (SELECT COUNT(*) FROM review_findings f WHERE f.agent_id = d.agent_id)
      ELSE (SELECT COUNT(*) FROM agent_questions q WHERE q.agent_id = d.agent_id)
    END AS total
  FROM discussions d JOIN agents a ON a.id = d.agent_id
  WHERE d.settled_at IS NULL AND a.status != 'closed'`;

function toDiscussion(row: DiscussionRow): Discussion {
  return {
    id: Number(row.id),
    agentId: Number(row.agent_id),
    agent: row.agent,
    item: row.item,
    n: row.n,
    total: Number(row.total),
    openedAt: row.opened_at,
  };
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

export function discussionLabel(discussion: Pick<Discussion, 'item' | 'n' | 'total'>): string {
  return `${discussion.item === 'finding' ? 'R' : 'Q'} ${discussion.n}/${discussion.total}`;
}

/** What a tool returns once an item is under discussion. */
export function underDiscussionText(discussion: Discussion): string {
  return `${discussionLabel(discussion)} under discussion: end your turn; record it once settled`;
}

// One line per open discussion, so a resume needs no memory of the conversation.
export function discussionReminder(discussions: readonly Discussion[]): string | undefined {
  if (!discussions.length) return undefined;
  return discussions
    .map((discussion) => {
      const [record, list] =
        discussion.item === 'finding'
          ? ['review_decide', 'review_findings']
          : ['agent_answer', 'agent_questions'];
      return `💬 ${discussionLabel(discussion)} of ${discussion.agent} under discussion: once settled, ${record} then ${list} to resume.`;
    })
    .join('\n');
}
