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

/** Replaces what was known of the same harness and models. */
export function putTokenLimit(
  ctx: Ctx,
  { harness, models, until }: TokenLimitInput,
  kept: Pick<TokenLimit, 'since' | 'choice' | 'sessions'> | undefined,
): TokenLimit {
  const key = [...models].toSorted().join(',');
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
  return limitOf(
    ctx.db
      .prepare('SELECT * FROM token_limits WHERE harness = ? AND models = ?')
      .get(harness, key) as unknown as Row,
  );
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
}

export function liftTokenLimit(ctx: Ctx, id: number): void {
  ctx.db.prepare('UPDATE token_limits SET lifted = 1 WHERE id = ?').run(id);
}

export function dropTokenLimit(ctx: Ctx, id: number): void {
  ctx.db.prepare('DELETE FROM token_limits WHERE id = ?').run(id);
}
