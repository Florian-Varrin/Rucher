import { type Ctx, nowIso } from './context.ts';

export const TURNS = ['working', 'waiting', 'failed'] as const;
export type Turn = (typeof TURNS)[number];

export interface TurnOptions {
  // Off when the installed hooks cannot end a turn, so the Main line never shows a turn stuck on.
  trackTurn?: boolean | undefined;
}

export function getTurn(ctx: Ctx, session: string): Turn | null {
  const row = ctx.db.prepare('SELECT turn FROM sessions WHERE id = ?').get(session) as
    | { turn: Turn | null }
    | undefined;
  return row?.turn ?? null;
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
           ELSE ?2 END
       WHERE id = ?3 AND turn IS NOT ?1`,
    )
    .run(turn, nowIso(ctx), session);
}

export function startTurn(ctx: Ctx, session: string): void {
  setTurn(ctx, session, 'working');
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
