import { type Ctx, nowIso } from './context.ts';
import { markActive } from './events.ts';
import { clearChosenAge } from './sessions.ts';

export const TURNS = ['working', 'waiting', 'failed'] as const;
export type Turn = (typeof TURNS)[number];

export function getTurn(ctx: Ctx, session: string): Turn | null {
  const row = ctx.db.prepare('SELECT turn FROM sessions WHERE id = ?').get(session) as
    | { turn: Turn | null }
    | undefined;
  return row?.turn ?? null;
}

export function getTurnStartedAt(ctx: Ctx, session: string): string | undefined {
  const row = ctx.db.prepare('SELECT turn_started_at FROM sessions WHERE id = ?').get(session) as
    | { turn_started_at: string | null }
    | undefined;
  return row?.turn_started_at ?? undefined;
}

// The UPDATE matches no row when the state already holds, so repeating a call writes nothing.
// A running turn keeps its start time when it moves between working and waiting.
function setTurn(ctx: Ctx, session: string, turn: Turn | null): void {
  ctx.db
    .prepare(
      `UPDATE sessions SET turn = ?1,
         turn_started_at = CASE
           WHEN ?1 IS NULL THEN NULL
           WHEN ?1 <> 'failed' AND turn IN ('working', 'waiting') THEN turn_started_at
           ELSE ?2 END,
         last_active_at = ?2
       WHERE id = ?3 AND turn IS NOT ?1`,
    )
    .run(turn, nowIso(ctx), session);
}

export function startTurn(ctx: Ctx, session: string): void {
  setTurn(ctx, session, 'working');
  markActive(ctx, session);
  clearChosenAge(ctx, session);
}

export function waitTurn(ctx: Ctx, session: string): void {
  setTurn(ctx, session, 'waiting');
}

export function failTurn(ctx: Ctx, session: string): void {
  setTurn(ctx, session, 'failed');
}

export function endTurn(ctx: Ctx, session: string): void {
  setTurn(ctx, session, null);
}
