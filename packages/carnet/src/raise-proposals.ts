import type { Ctx } from './context.ts';
import { nowIso } from './context.ts';
import { transaction } from './db/transaction.ts';

/** Time spent waiting for points while the machine had plenty left. */
export interface SpareWaitInput {
  // ISO date.
  at: string;
  session: string;
  // `machine.points` then.
  points: number;
  // Milliseconds.
  waited: number;
  // The highest share of all processors in use meanwhile, 0 to 1.
  cpu: number;
  // The least share of the memory available meanwhile, 0 to 1.
  memory: number;
}

export type SpareWaits = Pick<SpareWaitInput, 'waited' | 'cpu' | 'memory'> & {
  sessions: string[];
};

export type RaiseAnswer = 'accepted' | 'refused';

/** Rucher asks to raise `machine.points`, with the waits it bases it on. */
export interface RaiseProposal extends SpareWaits {
  id: number;
  at: string;
  from: number;
  to: number;
  // Null while asked.
  answer: RaiseAnswer | null;
  answeredAt: string | null;
}

interface Row {
  id: number;
  at: string;
  from_points: number;
  to_points: number;
  waited: number;
  cpu: number;
  memory: number;
  sessions: string;
  answer: RaiseAnswer | null;
  answered_at: string | null;
}

const proposalOf = (row: Row): RaiseProposal => ({
  id: row.id,
  at: row.at,
  from: row.from_points,
  to: row.to_points,
  waited: row.waited,
  cpu: row.cpu,
  memory: row.memory,
  sessions: JSON.parse(row.sessions) as string[],
  answer: row.answer,
  answeredAt: row.answered_at,
});

export function addSpareWaits(ctx: Ctx, waits: readonly SpareWaitInput[]): void {
  transaction(ctx, () => {
    const insert = ctx.db.prepare(
      `INSERT INTO load_spare_waits (at, session, points, waited, cpu, memory)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const { at, session, points, waited, cpu, memory } of waits) {
      insert.run(at, session, points, Math.round(waited), cpu, memory);
    }
  });
}

export interface NotedLimit {
  // ISO date it was first noticed.
  at: string;
  changed: boolean;
}

/**
 * Keeps the limit in force when it is not the last one kept. A change drops the open proposal.
 * It takes the write lock only then.
 */
export function noteMachineLimit(ctx: Ctx, points: number): NotedLimit {
  const kept = () =>
    ctx.db.prepare('SELECT at, points FROM machine_limits ORDER BY id DESC LIMIT 1').get() as
      | { at: string; points: number }
      | undefined;
  const seen = kept();
  if (seen?.points === points) return { at: seen.at, changed: false };
  return transaction(ctx, () => {
    const last = kept();
    if (last?.points === points) return { at: last.at, changed: false };
    const at = nowIso(ctx);
    ctx.db.prepare('INSERT INTO machine_limits (at, points) VALUES (?, ?)').run(at, points);
    if (last) ctx.db.prepare('DELETE FROM raise_proposals WHERE answer IS NULL').run();
    return { at, changed: last !== undefined };
  });
}

/** All that was waited since then under this limit; undefined when nothing was. */
export function spareWaits(ctx: Ctx, since: string, points: number): SpareWaits | undefined {
  const row = ctx.db
    .prepare(
      `SELECT SUM(waited) AS waited, MAX(cpu) AS cpu, MIN(memory) AS memory,
         json_group_array(DISTINCT session) AS sessions
       FROM load_spare_waits WHERE at >= ? AND points = ?`,
    )
    .get(since, points) as unknown as {
    waited: number | null;
    cpu: number;
    memory: number;
    sessions: string;
  };
  if (row.waited === null) return undefined;
  return { ...row, waited: row.waited, sessions: JSON.parse(row.sessions) as string[] };
}

/** The one asked or answered last. */
export function lastRaiseProposal(ctx: Ctx): RaiseProposal | undefined {
  const row = ctx.db.prepare('SELECT * FROM raise_proposals ORDER BY id DESC LIMIT 1').get();
  return row && proposalOf(row as unknown as Row);
}

export function addRaiseProposal(
  ctx: Ctx,
  { from, to, waited, cpu, memory, sessions }: SpareWaits & { from: number; to: number },
): void {
  ctx.db
    .prepare(
      `INSERT INTO raise_proposals (at, from_points, to_points, waited, cpu, memory, sessions)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(nowIso(ctx), from, to, waited, cpu, memory, JSON.stringify(sessions));
}

export function setRaiseSessions(ctx: Ctx, id: number, sessions: readonly string[]): void {
  ctx.db
    .prepare('UPDATE raise_proposals SET sessions = ? WHERE id = ?')
    .run(JSON.stringify(sessions), id);
}

export function answerRaiseProposal(ctx: Ctx, id: number, answer: RaiseAnswer): void {
  ctx.db
    .prepare('UPDATE raise_proposals SET answer = ?, answered_at = ? WHERE id = ?')
    .run(answer, nowIso(ctx), id);
}

export function dropRaiseProposal(ctx: Ctx, id: number): void {
  ctx.db.prepare('DELETE FROM raise_proposals WHERE id = ?').run(id);
}

/** A question asked in a session that is merged goes on in the other one. */
export function mergeRaiseSessions(ctx: Ctx, from: string, into: string): void {
  ctx.db.prepare('UPDATE load_spare_waits SET session = ? WHERE session = ?').run(into, from);
  const open = lastRaiseProposal(ctx);
  if (!open || open.answer !== null || !open.sessions.includes(from)) return;
  const sessions = open.sessions.map((session) => (session === from ? into : session));
  setRaiseSessions(ctx, open.id, [...new Set(sessions)]);
}
