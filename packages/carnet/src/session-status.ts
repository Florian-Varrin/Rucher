import type { Ctx } from './context.ts';
import type { Session, SessionKind } from './sessions.ts';
import { getAgentById } from './agents.ts';
import { applyUnderWay, hasWaitingAgent } from './status/view.ts';

export type SessionActivity = 'running' | 'waiting' | 'idle';
export type SessionAge = 'recent' | 'past' | 'dormant' | 'archived';
// An age set by hand: it only makes a session older.
export type ChosenAge = 'past' | 'dormant';

const AGES: readonly SessionAge[] = ['recent', 'past', 'dormant', 'archived'];

export interface AgeThreshold {
  past: number;
  dormant: number;
  archived: number;
}

export type AgeThresholds = Record<'named' | 'tmp', AgeThreshold>;

export const DEFAULT_AGE_THRESHOLDS: AgeThresholds = {
  named: { past: 3, dormant: 10, archived: 60 },
  tmp: { past: 1, dormant: 3, archived: 10 },
};

export interface ActivityOverlay {
  // A pending permission only the server knows.
  permissionPending?: boolean | undefined;
  // The server runs an agent of the session, or is about to: its main may be gone.
  agentRunner?: boolean | undefined;
  // Skips the agent query when set.
  agentWaiting?: boolean | undefined;
  // The session's own main asks: its running turn is not work.
  ownTurn?: boolean | undefined;
}

export interface SessionState {
  activity: SessionActivity;
  age: SessionAge;
}

// Local days on which any session of the workspace had work, newest first.
export function activeDays(ctx: Ctx): string[] {
  const rows = ctx.db
    .prepare(
      `SELECT DISTINCT date(events.at, 'localtime') AS day FROM events
       JOIN sessions ON sessions.id = events.session
       WHERE sessions.workspace = ? AND events.type NOT IN ('session.ended', 'session.archived', 'job_seen', 'job_move', 'job_notified')
       ORDER BY day DESC`,
    )
    .all(ctx.workspace) as { day: string }[];
  return rows.map((row) => row.day);
}

export function idleSince(ctx: Ctx, session: Session): string {
  const row = ctx.db
    .prepare(
      `SELECT MAX(
         last_active_at,
         COALESCE((SELECT MAX(at) FROM events
           WHERE session = sessions.id AND type NOT IN ('session.ended', 'job_seen', 'job_move', 'job_notified')), ''),
         COALESCE((SELECT MAX(updated_at) FROM agents WHERE session = sessions.id), '')
       ) AS at FROM sessions WHERE id = ?`,
    )
    .get(session.id) as { at: string };
  return row.at;
}

function hasRunningAgent(ctx: Ctx, session: string): boolean {
  return !!ctx.db
    .prepare(
      "SELECT 1 FROM agents WHERE session = ? AND status = 'running' AND stop_kind IS NULL LIMIT 1",
    )
    .get(session);
}

function hasApplyUnderWay(ctx: Ctx, session: string): boolean {
  return ctx.db
    .prepare("SELECT id FROM agents WHERE session = ? AND status = 'apply'")
    .all(session)
    .some((row) => applyUnderWay(ctx, getAgentById(ctx, Number(row['id']))!));
}

// Not live (no process, nothing attached), stale rows say nothing: only the overlay does.
export function sessionActivity(
  ctx: Ctx,
  session: Session,
  overlay: ActivityOverlay = {},
): SessionActivity {
  if (overlay.agentWaiting ?? hasWaitingAgent(ctx, session)) return 'waiting';
  if (overlay.permissionPending) return 'waiting';
  if (session.archivedAt === null && ctx.waitsBeside?.(session.id)) return 'waiting';
  if (hasApplyUnderWay(ctx, session.id)) return 'running';
  if (session.status !== 'running' && session.attachedTo === null) {
    return overlay.agentRunner ? 'running' : 'idle';
  }
  const turn = ctx.db.prepare('SELECT turn FROM sessions WHERE id = ?').get(session.id) as {
    turn: string | null;
  };
  if (turn.turn === 'waiting') return 'waiting';
  if ((turn.turn === 'working' && !overlay.ownTurn) || hasRunningAgent(ctx, session.id))
    return 'running';
  return 'idle';
}

function thresholdsOf(kind: SessionKind, thresholds: AgeThresholds): AgeThreshold {
  return kind === 'temp' ? thresholds.tmp : thresholds.named;
}

export function sessionAge(
  ctx: Ctx,
  session: Session,
  activity: SessionActivity,
  thresholds: AgeThresholds = DEFAULT_AGE_THRESHOLDS,
  days: readonly string[] = activeDays(ctx),
): SessionAge {
  if (session.archivedAt !== null) return 'archived';
  if (activity !== 'idle' || session.pinnedAt !== null) return 'recent';
  const reached = reachedAge(ctx, session, thresholds, days);
  const chosen = session.chosenAge;
  return chosen && AGES.indexOf(chosen) > AGES.indexOf(reached) ? chosen : reached;
}

function reachedAge(
  ctx: Ctx,
  session: Session,
  thresholds: AgeThresholds,
  days: readonly string[],
): SessionAge {
  const idle = idleSince(ctx, session);
  const unpinned = session.unpinnedAt ?? '';
  const since = new Date(unpinned > idle ? unpinned : idle);
  const count = days.filter((day) => day > localDay(since)).length;
  const limits = thresholdsOf(session.kind, thresholds);
  if (count >= limits.archived) return 'archived';
  if (count >= limits.dormant) return 'dormant';
  if (count >= limits.past) return 'past';
  return 'recent';
}

function localDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function sessionState(
  ctx: Ctx,
  session: Session,
  thresholds: AgeThresholds = DEFAULT_AGE_THRESHOLDS,
  overlay: ActivityOverlay = {},
  days?: readonly string[],
): SessionState {
  const activity = sessionActivity(ctx, session, overlay);
  return { activity, age: sessionAge(ctx, session, activity, thresholds, days) };
}

// The active days are read once for the whole batch.
export function sessionStates(
  ctx: Ctx,
  sessions: readonly Session[],
  thresholds: AgeThresholds = DEFAULT_AGE_THRESHOLDS,
  overlays: ReadonlyMap<string, ActivityOverlay> = new Map(),
): Map<string, SessionState> {
  const days = activeDays(ctx);
  return new Map(
    sessions.map((session) => [
      session.id,
      sessionState(ctx, session, thresholds, overlays.get(session.id), days),
    ]),
  );
}

export function rawLive(session: Session): boolean {
  return session.status === 'running' || session.attachedTo !== null;
}

// Sessions whose age reached the archive threshold, not yet stamped and not live.
export function agedSessions(
  ctx: Ctx,
  sessions: readonly Session[],
  thresholds: AgeThresholds = DEFAULT_AGE_THRESHOLDS,
  isLive: (session: Session) => boolean = rawLive,
): Session[] {
  const states = sessionStates(ctx, sessions, thresholds);
  return sessions.filter(
    (session) =>
      session.archivedAt === null && states.get(session.id)?.age === 'archived' && !isLive(session),
  );
}
