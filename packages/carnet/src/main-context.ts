import { RucherError } from '@rucher/protocol';
import { type Ctx, nowIso } from './context.ts';
import { checkAgentInSession } from './agents.ts';

// How a delivery reached the main: ahead of the human's message, with a tool result, or after a
// compaction. `lead`: the job's orchestrator read it in its place.
export const MAIN_CONTEXT_VIA = ['message', 'tool', 'compaction', 'lead'] as const;
export type MainContextVia = (typeof MAIN_CONTEXT_VIA)[number];

// Raw data only: the line is rendered from kind and data, so Carnet holds no wording.
export interface MainContextItem {
  id: number;
  session: string;
  kind: string;
  agentId: number | null;
  data: unknown;
  actor: string | null;
  createdAt: string;
  deliveredAt: string | null;
  via: MainContextVia | null;
  // The reply or agent line it belongs to.
  line: string | null;
  // What the session read, once delivered.
  text: string | null;
}

export interface EnqueueMainContextInput {
  kind: string;
  agentId?: number | null | undefined;
  data?: unknown;
  actor?: string | null | undefined;
  line?: string | null | undefined;
}

interface MainContextRow {
  id: number;
  session: string;
  kind: string;
  agent_id: number | null;
  data: string;
  actor: string | null;
  created_at: string;
  delivered_at: string | null;
  via: MainContextVia | null;
  line: string | null;
  text: string | null;
}

function toItem(row: MainContextRow): MainContextItem {
  return {
    id: Number(row.id),
    session: row.session,
    kind: row.kind,
    agentId: row.agent_id === null ? null : Number(row.agent_id),
    data: JSON.parse(row.data),
    actor: row.actor,
    createdAt: row.created_at,
    deliveredAt: row.delivered_at,
    via: row.via,
    line: row.line,
    text: row.text,
  };
}

export function enqueueMainContext(
  ctx: Ctx,
  session: string,
  input: EnqueueMainContextInput,
): MainContextItem {
  if (!input.kind) throw new RucherError('INVALID_INPUT', 'A main context line needs its kind');
  if (input.agentId != null) checkAgentInSession(ctx, session, input.agentId);
  const result = ctx.db
    .prepare(
      `INSERT INTO main_context (session, kind, agent_id, data, actor, created_at, line)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      session,
      input.kind,
      input.agentId ?? null,
      JSON.stringify(input.data ?? null),
      input.actor ?? null,
      nowIso(ctx),
      input.line ?? null,
    );
  const row = ctx.db
    .prepare('SELECT * FROM main_context WHERE id = ?')
    .get(Number(result.lastInsertRowid)) as unknown as MainContextRow;
  return toItem(row);
}

// Oldest first.
export function pendingMainContext(ctx: Ctx, session: string): MainContextItem[] {
  const rows = ctx.db
    .prepare('SELECT * FROM main_context WHERE session = ? AND delivered_at IS NULL ORDER BY id')
    .all(session) as unknown as MainContextRow[];
  return rows.map(toItem);
}

// Marks the pending lines (all, or only the given ids) and returns those it marked: a line already
// delivered is never returned again.
export function deliverMainContext(
  ctx: Ctx,
  session: string,
  via: MainContextVia,
  ids?: readonly number[],
): MainContextItem[] {
  if (!MAIN_CONTEXT_VIA.includes(via)) {
    throw new RucherError('INVALID_INPUT', `Unknown delivery ${via}`);
  }
  const pending = pendingMainContext(ctx, session).filter(
    (item) => ids === undefined || ids.includes(item.id),
  );
  if (pending.length === 0) return [];
  const at = nowIso(ctx);
  const mark = ctx.db.prepare(
    'UPDATE main_context SET delivered_at = ?, via = ? WHERE id = ? AND delivered_at IS NULL',
  );
  for (const item of pending) mark.run(at, via, item.id);
  return pending.map((item) => ({ ...item, deliveredAt: at, via }));
}

// Back to pending, for a delivery that never reached the main.
export function restoreMainContext(ctx: Ctx, session: string, ids: readonly number[]): void {
  const restore = ctx.db.prepare(
    'UPDATE main_context SET delivered_at = NULL, via = NULL, text = NULL WHERE session = ? AND id = ?',
  );
  for (const id of ids) restore.run(session, id);
}

export function setMainContextText(ctx: Ctx, session: string, id: number, text: string): void {
  ctx.db
    .prepare('UPDATE main_context SET text = ? WHERE session = ? AND id = ?')
    .run(text, session, id);
}

// Attaches each pending row without a line to the newest of these agent lines about its agent. A
// name is used again once closed: only the lines said while it was that agent's count. A row older
// than `since` comes from a gesture those lines do not tell. Returns how many it attached.
export function linkContext(
  ctx: Ctx,
  session: string,
  lines: readonly string[],
  since: string,
): number {
  if (lines.length === 0) return 0;
  const newest = `SELECT agent_lines.id FROM agent_lines
    JOIN agents ON agents.name = agent_lines.agent AND agents.session = agent_lines.session
    WHERE agents.id = main_context.agent_id AND agent_lines.session = main_context.session
      AND agent_lines.id IN (${lines.map(() => '?').join(', ')})
      AND agent_lines.at >= agents.started_at
      AND NOT EXISTS (SELECT 1 FROM agents later
        WHERE later.session = agents.session AND later.name = agents.name AND later.id > agents.id
          AND later.started_at <= agent_lines.at)
    ORDER BY agent_lines.at DESC, agent_lines.rowid DESC LIMIT 1`;
  return Number(
    ctx.db
      .prepare(
        `UPDATE main_context SET line = (${newest})
         WHERE session = ? AND delivered_at IS NULL AND line IS NULL AND created_at >= ?
           AND EXISTS (${newest})`,
      )
      .run(...lines, session, since, ...lines).changes,
  );
}

// For a gesture that did not happen.
export function dropMainContext(ctx: Ctx, session: string, id: number): void {
  ctx.db
    .prepare('DELETE FROM main_context WHERE session = ? AND id = ? AND delivered_at IS NULL')
    .run(session, id);
}

export interface ListMainContextOptions {
  delivered?: boolean | undefined;
  kinds?: readonly string[] | undefined;
  limit?: number | undefined;
}

// Newest first.
export function listMainContext(
  ctx: Ctx,
  session: string,
  options: ListMainContextOptions = {},
): MainContextItem[] {
  const delivered =
    options.delivered === undefined
      ? ''
      : options.delivered
        ? ' AND delivered_at IS NOT NULL'
        : ' AND delivered_at IS NULL';
  const { kinds = [] } = options;
  const of = kinds.length ? ` AND kind IN (${kinds.map(() => '?').join(', ')})` : '';
  const rows = ctx.db
    .prepare(
      `SELECT * FROM main_context WHERE session = ?${delivered}${of} ORDER BY id DESC LIMIT ?`,
    )
    .all(session, ...kinds, options.limit ?? -1) as unknown as MainContextRow[];
  return rows.map(toItem);
}
