import type { Ctx } from './context.ts';
import { nowIso } from './context.ts';

/** A harness out of tokens, for the whole account or for some models. */
export interface TokenLimit {
  id: number;
  harness: string;
  // A word of the model ids it covers; empty for all of them.
  models: string[];
  since: string;
  until: string | null;
  // What the user chose; null while asked.
  choice: string | null;
  // It holds nothing back any more, though it may still be asked about.
  lifted: boolean;
  // The sessions it stopped something in.
  sessions: string[];
}

/** An agent or a session a limit holds, until it goes on. */
export interface TokenHold {
  // `agent:<id>` or `session:<id>`.
  subject: string;
  session: string;
  limit: number;
  // What the user chose for that limit, kept once the limit is gone.
  choice: string | null;
  // The user closed its session: it waits for that one to be opened again.
  closed: boolean;
}

export interface TokenLimitInput {
  harness: string;
  models: readonly string[];
  until: string | null;
}

interface Row {
  id: number;
  harness: string;
  models: string;
  since: string;
  until: string | null;
  choice: string | null;
  lifted: number;
  sessions: string;
}

const limitOf = (row: Row): TokenLimit => ({
  ...row,
  lifted: row.lifted === 1,
  models: row.models ? row.models.split(',') : [],
  sessions: JSON.parse(row.sessions) as string[],
});

export function listTokenLimits(ctx: Ctx): TokenLimit[] {
  return (ctx.db.prepare('SELECT * FROM token_limits ORDER BY id').all() as unknown as Row[]).map(
    limitOf,
  );
}

/**
 * Replaces what was known of the same harness and models. Without `kept` it is another limit: it
 * takes over those the old one holds, unanswered again, but not those left with Do nothing.
 */
export function putTokenLimit(
  ctx: Ctx,
  { harness, models, until }: TokenLimitInput,
  kept: Pick<TokenLimit, 'since' | 'choice' | 'sessions'> | undefined,
): TokenLimit {
  const key = [...models].toSorted().join(',');
  const select = ctx.db.prepare('SELECT * FROM token_limits WHERE harness = ? AND models = ?');
  const before = select.get(harness, key) as unknown as Row | undefined;
  if (before && !kept) dropTokenLimit(ctx, before.id);
  ctx.db
    .prepare(
      `INSERT INTO token_limits (harness, models, since, until, choice, sessions)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (harness, models) DO UPDATE
       SET since = excluded.since, until = excluded.until, choice = excluded.choice,
         lifted = 0, sessions = excluded.sessions`,
    )
    .run(
      harness,
      key,
      kept?.since ?? nowIso(ctx),
      until,
      kept?.choice ?? null,
      JSON.stringify(kept?.sessions ?? []),
    );
  const limit = limitOf(select.get(harness, key) as unknown as Row);
  if (before && !kept) {
    const moved = ctx.db
      .prepare(
        `UPDATE token_holds SET limit_id = ?, choice = NULL
         WHERE limit_id = ? AND choice IS NOT 'nothing' RETURNING session`,
      )
      .all(limit.id, before.id) as unknown as { session: string }[];
    for (const { session } of moved) addTokenLimitSession(ctx, limit.id, session);
  } else if (kept) {
    ctx.db
      .prepare('UPDATE token_holds SET choice = ? WHERE limit_id = ?')
      .run(kept.choice, limit.id);
  }
  return limit;
}

export function listTokenHolds(ctx: Ctx): TokenHold[] {
  const rows = ctx.db
    .prepare(
      `SELECT subject, session, limit_id AS "limit", choice, closed FROM token_holds
       ORDER BY rowid`,
    )
    .all() as unknown as (Omit<TokenHold, 'closed'> & { closed: number })[];
  return rows.map((row) => ({ ...row, closed: row.closed === 1 }));
}

/** One left with Do nothing stays with its limit: no later one takes it over. */
export function holdForTokens(
  ctx: Ctx,
  { subject, session, limit }: Omit<TokenHold, 'choice' | 'closed'>,
): void {
  ctx.db
    .prepare(
      `INSERT INTO token_holds (subject, session, limit_id, choice)
       VALUES (?1, ?2, ?3, (SELECT choice FROM token_limits WHERE id = ?3))
       ON CONFLICT (subject) DO UPDATE SET limit_id = excluded.limit_id, choice = excluded.choice
       WHERE choice IS NOT 'nothing' OR limit_id = excluded.limit_id`,
    )
    .run(subject, session, limit);
  addTokenLimitSession(ctx, limit, session);
}

/** Held for no limit any more, until a person starts it: none that comes or ends moves it. */
export function leaveTokenHold(ctx: Ctx, subject: string): void {
  ctx.db
    .prepare(`UPDATE token_holds SET limit_id = 0, choice = 'nothing' WHERE subject = ?`)
    .run(subject);
}

export function releaseTokenHold(ctx: Ctx, subject: string): void {
  ctx.db.prepare('DELETE FROM token_holds WHERE subject = ?').run(subject);
}

// An agent is found through its own row: a merge moves it to another session.
const OF_SESSION = `session = ?1 OR subject IN (SELECT 'agent:' || id FROM agents WHERE session = ?1)`;

/** The session's own hold goes; what else it holds waits for the session to be opened again. */
export function closeTokenHolds(ctx: Ctx, session: string): void {
  releaseTokenHold(ctx, `session:${session}`);
  ctx.db.prepare(`UPDATE token_holds SET closed = 1 WHERE ${OF_SESSION}`).run(session);
}

export function reopenTokenHolds(ctx: Ctx, session: string): void {
  ctx.db.prepare(`UPDATE token_holds SET closed = 0 WHERE ${OF_SESSION}`).run(session);
}

/** The agents moved by a merge are asked about in their new session; the old one's own hold goes. */
export function mergeTokenHolds(ctx: Ctx, from: string, into: string): void {
  releaseTokenHold(ctx, `session:${from}`);
  ctx.db
    .prepare(
      `UPDATE token_holds SET session = ?2, closed = CASE WHEN EXISTS (
           SELECT 1 FROM sessions WHERE id = ?2 AND json_extract(attached_to, '$.kind') = 'server'
         ) THEN 0 ELSE closed END
       WHERE session = ?1`,
    )
    .run(from, into);
  for (const { id, sessions } of listTokenLimits(ctx)) {
    if (!sessions.includes(from)) continue;
    const merged = new Set(sessions.map((session) => (session === from ? into : session)));
    ctx.db
      .prepare('UPDATE token_limits SET sessions = ? WHERE id = ?')
      .run(JSON.stringify([...merged]), id);
  }
}

export function addTokenLimitSession(ctx: Ctx, id: number, session: string): void {
  ctx.db
    .prepare(
      `UPDATE token_limits SET sessions = json_insert(sessions, '$[#]', ?)
       WHERE id = ? AND NOT EXISTS (SELECT 1 FROM json_each(sessions) WHERE value = ?)`,
    )
    .run(session, id, session);
}

export function chooseTokenLimit(ctx: Ctx, id: number, choice: string): void {
  ctx.db.prepare('UPDATE token_limits SET choice = ? WHERE id = ?').run(choice, id);
  ctx.db.prepare('UPDATE token_holds SET choice = ? WHERE limit_id = ?').run(choice, id);
}

export function liftTokenLimit(ctx: Ctx, id: number): void {
  ctx.db.prepare('UPDATE token_limits SET lifted = 1 WHERE id = ?').run(id);
}

export function dropTokenLimit(ctx: Ctx, id: number): void {
  ctx.db.prepare('DELETE FROM token_limits WHERE id = ?').run(id);
}
