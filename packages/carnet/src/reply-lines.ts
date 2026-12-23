import { randomUUID } from 'node:crypto';
import { checkAgentInSession } from './agents.ts';
import { type Ctx, nowIso } from './context.ts';

export const REPLY_LINES_KEEP_DAYS = 7;
const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

export type ReplyLineState = 'sent' | 'done' | 'failed' | 'passed-on';

export interface ReplyTarget {
  type: 'agent' | 'session' | 'server';
  name: string | null;
}

// One reply of the supervisor, updated in place as what it started goes on.
export interface StoredReplyLine {
  id: string;
  session: string;
  item: string | null;
  job: number | null;
  agentId: number | null;
  to: ReplyTarget;
  text: string;
  // The exact text sent.
  sent: string | null;
  state: ReplyLineState;
  at: string;
  updatedAt: string;
}

export interface AddReplyLineInput {
  id?: string | undefined;
  item?: string | null | undefined;
  job?: number | null | undefined;
  agentId?: number | null | undefined;
  to: ReplyTarget;
  text: string;
  sent?: string | null | undefined;
  state?: ReplyLineState | undefined;
}

export interface UpdateReplyLineInput {
  state?: ReplyLineState | undefined;
  text?: string | undefined;
  sent?: string | undefined;
}

interface ReplyLineRow {
  id: string;
  session: string;
  item: string | null;
  job: number | null;
  agent_id: number | null;
  to_type: ReplyTarget['type'];
  to_name: string | null;
  text: string;
  sent: string | null;
  state: ReplyLineState;
  at: string;
  updated_at: string;
}

function toLine(row: ReplyLineRow): StoredReplyLine {
  return {
    id: row.id,
    session: row.session,
    item: row.item,
    job: row.job === null ? null : Number(row.job),
    agentId: row.agent_id === null ? null : Number(row.agent_id),
    to: { type: row.to_type, name: row.to_name },
    text: row.text,
    sent: row.sent,
    state: row.state,
    at: row.at,
    updatedAt: row.updated_at,
  };
}

export function getReplyLine(ctx: Ctx, id: string): StoredReplyLine | undefined {
  const row = ctx.db.prepare('SELECT * FROM reply_lines WHERE id = ?').get(id) as
    | ReplyLineRow
    | undefined;
  return row && toLine(row);
}

export function addReplyLine(ctx: Ctx, session: string, input: AddReplyLineInput): StoredReplyLine {
  if (input.agentId != null) checkAgentInSession(ctx, session, input.agentId);
  const id = input.id ?? randomUUID();
  const at = nowIso(ctx);
  ctx.db
    .prepare(
      `INSERT INTO reply_lines
         (id, session, item, job, agent_id, to_type, to_name, text, sent, state, at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      session,
      input.item ?? null,
      input.job ?? null,
      input.agentId ?? null,
      input.to.type,
      input.to.name,
      input.text,
      input.sent ?? null,
      input.state ?? 'sent',
      at,
      at,
    );
  return getReplyLine(ctx, id) as StoredReplyLine;
}

// Undefined when the line is gone.
export function updateReplyLine(
  ctx: Ctx,
  id: string,
  input: UpdateReplyLineInput,
): StoredReplyLine | undefined {
  ctx.db
    .prepare(
      `UPDATE reply_lines SET state = COALESCE(?, state), text = COALESCE(?, text),
         sent = COALESCE(?, sent), updated_at = ?
       WHERE id = ?`,
    )
    .run(input.state ?? null, input.text ?? null, input.sent ?? null, nowIso(ctx), id);
  return getReplyLine(ctx, id);
}

// Oldest first. Without `limit`, every line still kept.
export function listReplyLines(ctx: Ctx, session: string, limit?: number): StoredReplyLine[] {
  if (limit === undefined) {
    const rows = ctx.db
      .prepare('SELECT * FROM reply_lines WHERE session = ? ORDER BY at, rowid')
      .all(session) as unknown as ReplyLineRow[];
    return rows.map(toLine);
  }
  const rows = ctx.db
    .prepare('SELECT * FROM reply_lines WHERE session = ? ORDER BY at DESC, rowid DESC LIMIT ?')
    .all(session, limit) as unknown as ReplyLineRow[];
  return rows.reverse().map(toLine);
}

export function purgeReplyLines(ctx: Ctx, olderThanDays = REPLY_LINES_KEEP_DAYS): number {
  const cutoff = new Date(ctx.now().getTime() - olderThanDays * DAY_MILLISECONDS).toISOString();
  return Number(ctx.db.prepare('DELETE FROM reply_lines WHERE at < ?').run(cutoff).changes);
}
