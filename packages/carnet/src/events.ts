import { type Authorisation, AuthorisationSchema, RucherError } from '@rucher/protocol';
import { type Ctx, nowIso } from './context.ts';

export const EVENT_TYPES = [
  'started',
  'finished',
  'answered',
  'applied',
  'tested',
  'committed',
  'pushed',
  'pr',
  'dropped',
  'injected',
  'promoted',
  'triaged',
  'reopened',
  'briefed',
  'plan_sent',
  'plan_refused',
  'spec_requested',
  'told',
  'round_sent',
  'spawn_held',
  'spawn_released',
  'compacted',
  'context_warned',
  'step_given',
  'launched',
  'steps_confirmed',
  'step_held',
  'step_restarted',
  'step_skipped',
  'job_held',
  'job_resumed',
  'unapplied',
  'lead_turn',
  'gesture',
  'gesture_held',
  'job_move',
  'job_seen',
  'job_done',
  'job_notified',
  'turn_failed',
  'turn_recovered',
] as const;

const SERVER_EVENT_TYPES = [
  'plan_sent',
  'plan_refused',
  'spec_requested',
  'told',
  'round_sent',
  'spawn_held',
  'spawn_released',
  'compacted',
  'context_warned',
  'step_given',
  'launched',
  'steps_confirmed',
  'step_held',
  'step_restarted',
  'step_skipped',
  'job_held',
  'job_resumed',
  'unapplied',
  'lead_turn',
  'gesture',
  'gesture_held',
  'job_move',
  'job_seen',
  'job_done',
  'job_notified',
  'turn_failed',
  'turn_recovered',
] as const;

export const LOGGABLE_EVENT_TYPES = EVENT_TYPES.filter(
  (type): type is Exclude<(typeof EVENT_TYPES)[number], (typeof SERVER_EVENT_TYPES)[number]> =>
    !(SERVER_EVENT_TYPES as readonly string[]).includes(type),
);

export const SESSION_EVENT_TYPES = [
  'session.started',
  'session.resumed',
  'session.ended',
  'session.forked',
  'session.active',
  'session.archived',
] as const;

export type AgentEventType = (typeof EVENT_TYPES)[number];
export type SessionEventType = (typeof SESSION_EVENT_TYPES)[number];
export type EventType = AgentEventType | SessionEventType;

const ALL_EVENT_TYPES: readonly string[] = [...EVENT_TYPES, ...SESSION_EVENT_TYPES];

export interface CarnetEvent {
  id: number;
  session: string;
  at: string;
  type: EventType;
  agent: string | null;
  agentId: number | null;
  commit: string | null;
  link: string | null;
  note: string | null;
  payload: unknown;
  // What authorised the gesture, when it was told.
  authorisation: Authorisation | null;
}

export interface LogEventInput {
  type: EventType;
  agent?: string | undefined;
  // Without it, the agent of that name: the open one, else the latest closed.
  agentId?: number | undefined;
  payload?: unknown;
  commit?: string | undefined;
  link?: string | undefined;
  note?: string | undefined;
  authorisation?: Authorisation | undefined;
}

export interface ReadEventsOptions {
  session: string;
  limit?: number | undefined;
  agentOnly?: boolean | undefined;
  kind?: string | undefined;
}

interface EventRow {
  id: number;
  session: string;
  at: string;
  type: EventType;
  agent: string | null;
  agent_id: number | null;
  commit_sha: string | null;
  link: string | null;
  note: string | null;
  payload: string | null;
  authorised_by: Authorisation['by'] | null;
  authorised_words: string | null;
}

export function isEventType(value: unknown): value is EventType {
  return typeof value === 'string' && ALL_EVENT_TYPES.includes(value);
}

function agentIdByName(ctx: Ctx, session: string, name: string): number | null {
  const row = ctx.db
    .prepare(
      `SELECT id FROM agents WHERE session = ? AND name = ?
       ORDER BY status = 'closed', id DESC LIMIT 1`,
    )
    .get(session, name) as { id: number } | undefined;
  return row ? Number(row.id) : null;
}

function toEvent(row: EventRow): CarnetEvent {
  return {
    id: row.id,
    session: row.session,
    at: row.at,
    type: row.type,
    agent: row.agent,
    agentId: row.agent_id === null ? null : Number(row.agent_id),
    commit: row.commit_sha,
    link: row.link,
    note: row.note,
    payload: row.payload === null ? null : (JSON.parse(row.payload) as unknown),
    authorisation:
      row.authorised_by === null
        ? null
        : {
            by: row.authorised_by,
            ...(row.authorised_words === null ? {} : { words: row.authorised_words }),
          },
  };
}

export function logEvent(ctx: Ctx, session: string, input: LogEventInput): CarnetEvent {
  if (!isEventType(input.type)) {
    throw new RucherError('INVALID_EVENT_TYPE', `Unknown event type "${String(input.type)}"`);
  }
  const authorisation = AuthorisationSchema.optional().safeParse(input.authorisation);
  if (!authorisation.success) {
    throw new RucherError(
      'INVALID_INPUT',
      'Only an orchestrator or a session claims the words of a person',
    );
  }
  const agentId =
    input.agentId ?? (input.agent === undefined ? null : agentIdByName(ctx, session, input.agent));
  const result = ctx.db
    .prepare(
      `INSERT INTO events (session, at, type, agent, agent_id, commit_sha, link, note, payload,
         authorised_by, authorised_words)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      session,
      nowIso(ctx),
      input.type,
      input.agent ?? null,
      agentId,
      input.commit ?? null,
      input.link ?? null,
      input.note ?? null,
      input.payload === undefined ? null : JSON.stringify(input.payload),
      input.authorisation?.by ?? null,
      input.authorisation?.words ?? null,
    );
  const row = ctx.db
    .prepare('SELECT * FROM events WHERE id = ?')
    .get(result.lastInsertRowid) as unknown as EventRow;
  return toEvent(row);
}

export function readEvents(
  ctx: Ctx,
  { session, limit = 20, agentOnly = false, kind }: ReadEventsOptions,
): CarnetEvent[] {
  const filters = [
    // Frequent, and they would push out what a short read is for.
    "AND type NOT IN ('session.active', 'compacted', 'context_warned', 'launched', 'lead_turn', 'job_move', 'job_seen', 'turn_recovered')",
    agentOnly ? "AND type NOT LIKE 'session.%'" : '',
    kind
      ? 'AND agent_id IN (SELECT id FROM agents WHERE session = events.session AND kind = ?)'
      : '',
  ].join(' ');
  const parameters: string[] = kind ? [session, kind] : [session];
  const rows = ctx.db
    .prepare(
      `SELECT * FROM (SELECT * FROM events WHERE session = ? ${filters} ORDER BY at DESC, id DESC LIMIT ?) ORDER BY at, id`,
    )
    .all(...parameters, limit) as unknown as EventRow[];
  return rows.map(toEvent);
}

/**
 * The gestures held for the user that no later line settles, oldest first. One whose call began and
 * has no outcome is one of them, its payload saying `started`.
 */
export function heldGestures(ctx: Ctx, session: string): CarnetEvent[] {
  const answers = `SELECT 1 FROM events WHERE session = ?1 AND type = 'gesture' AND at >= held.at
    AND json_extract(payload, '$.held') = held.id AND json_extract(payload, '$.started') IS`;
  const rows = ctx.db
    .prepare(
      `SELECT *, EXISTS (${answers} NOT NULL) AS started FROM events AS held
       WHERE session = ?1 AND type = 'gesture_held' AND NOT EXISTS (${answers} NULL)
       ORDER BY at, id`,
    )
    .all(session) as unknown as (EventRow & { started: number })[];
  return rows.map(({ started, ...row }) => {
    const event = toEvent(row);
    return started ? { ...event, payload: { ...(event.payload as object), started: true } } : event;
  });
}

/** The last time a job was declared done. */
export function lastJobEnd(ctx: Ctx, session: string, job: number): CarnetEvent | undefined {
  const row = ctx.db
    .prepare(
      `SELECT * FROM events WHERE session = ? AND type = 'job_done'
         AND json_extract(payload, '$.job') = ? ORDER BY id DESC LIMIT 1`,
    )
    .get(session, job) as EventRow | undefined;
  return row && toEvent(row);
}

/**
 * When the agent was last set to work: its start, or what took it up again. A message added to work
 * under way is not one.
 */
export function lastSetToWork(ctx: Ctx, agentId: number): string | undefined {
  const row = ctx.db
    .prepare(
      `SELECT max(at) AS at FROM events WHERE agent_id = ?
         AND (type IN ('started', 'launched', 'promoted') OR json_extract(payload, '$.resumed'))`,
    )
    .get(agentId) as { at: string | null };
  return row.at ?? undefined;
}

/** Each job that was declared done, and whether its last end was told to the user. */
export function recordedJobEnds(ctx: Ctx): { session: string; job: number; notified: boolean }[] {
  const rows = ctx.db
    .prepare(
      `SELECT d.session, json_extract(d.payload, '$.job') AS job, EXISTS (
         SELECT 1 FROM events n WHERE n.type = 'job_notified' AND n.session = d.session
           AND json_extract(n.payload, '$.job') = json_extract(d.payload, '$.job') AND n.id > d.id
       ) AS notified
       FROM events d WHERE d.id IN (
         SELECT max(id) FROM events WHERE type = 'job_done'
         GROUP BY session, json_extract(payload, '$.job'))`,
    )
    .all() as unknown as { session: string; job: number; notified: number }[];
  return rows.map((row) => ({
    session: row.session,
    job: Number(row.job),
    notified: !!row.notified,
  }));
}

/** A compaction of an agent's conversation; `uuid` is its boundary's in the harness's transcript. */
export interface CompactionRecord {
  uuid: string;
  trigger?: 'manual' | 'auto' | undefined;
  preTokens?: number | undefined;
  postTokens?: number | undefined;
  // When the harness compacted, which may be well before it is recorded.
  at?: string | undefined;
}

// Unique per agent only: copied transcripts share uuids.
export function logCompaction(
  ctx: Ctx,
  agent: { id: number; name: string; session: string },
  compaction: CompactionRecord,
): void {
  const known = ctx.db
    .prepare(
      `SELECT 1 FROM events
       WHERE agent_id = ? AND type = 'compacted' AND json_extract(payload, '$.uuid') = ?`,
    )
    .get(agent.id, compaction.uuid);
  if (known) return;
  const { uuid, trigger, preTokens, postTokens, at } = compaction;
  logEvent(ctx, agent.session, {
    type: 'compacted',
    agent: agent.name,
    agentId: agent.id,
    payload: { uuid, trigger, preTokens, postTokens, at },
  });
}

export function compactionCount(ctx: Ctx, agentId: number): number {
  const row = ctx.db
    .prepare(`SELECT COUNT(*) AS count FROM events WHERE agent_id = ? AND type = 'compacted'`)
    .get(agentId) as { count: number };
  return Number(row.count);
}

// A compaction recorded late may be older than the warning: its own time tells.
const WARNINGS_SINCE_COMPACTION = `FROM events AS warning
  WHERE warning.type = 'context_warned' AND NOT EXISTS (
    SELECT 1 FROM events AS compaction
    WHERE compaction.agent_id = warning.agent_id AND compaction.type = 'compacted'
      AND compaction.id > warning.id
      AND COALESCE(json_extract(compaction.payload, '$.at') > warning.at, 1))`;

// False when the agent was already warned since its last compaction.
export function logContextWarning(
  ctx: Ctx,
  agent: { id: number; name: string; session: string },
): boolean {
  const warned = ctx.db
    .prepare(`SELECT 1 ${WARNINGS_SINCE_COMPACTION} AND warning.agent_id = ?`)
    .get(agent.id);
  if (warned) return false;
  logEvent(ctx, agent.session, { type: 'context_warned', agent: agent.name, agentId: agent.id });
  return true;
}

/** The ids of a session's agents warned since their last compaction. */
export function warnedAgents(ctx: Ctx, session: string): Set<number> {
  const rows = ctx.db
    .prepare(
      `SELECT warning.agent_id ${WARNINGS_SINCE_COMPACTION}
       AND warning.agent_id IN (SELECT id FROM agents WHERE session = ?)`,
    )
    .all(session) as { agent_id: number }[];
  return new Set(rows.map((row) => Number(row.agent_id)));
}

/** By agent id, for a session's agents; one never compacted has no entry. */
export function compactionCounts(ctx: Ctx, session: string): Map<number, number> {
  const rows = ctx.db
    .prepare(
      `SELECT agent_id, COUNT(*) AS count FROM events
       WHERE type = 'compacted' AND agent_id IN (SELECT id FROM agents WHERE session = ?)
       GROUP BY agent_id`,
    )
    .all(session) as { agent_id: number; count: number }[];
  return new Map(rows.map((row) => [Number(row.agent_id), Number(row.count)]));
}

/** The last plan version an agent was sent, 0 when none. */
export function sentPlanVersion(ctx: Ctx, agentId: number): number {
  const row = ctx.db
    .prepare(
      `SELECT payload FROM events WHERE agent_id = ? AND type = 'plan_sent' ORDER BY id DESC LIMIT 1`,
    )
    .get(agentId) as { payload: string } | undefined;
  return row ? (JSON.parse(row.payload) as { version: number }).version : 0;
}

/** The plan a hand-in last refused, so an unchanged report is refused again. */
export function refusedPlan(
  ctx: Ctx,
  agentId: number,
): { version: number; content: string } | undefined {
  const row = ctx.db
    .prepare(
      `SELECT payload FROM events WHERE agent_id = ? AND type = 'plan_refused' ORDER BY id DESC LIMIT 1`,
    )
    .get(agentId) as { payload: string } | undefined;
  return row ? (JSON.parse(row.payload) as { version: number; content: string }) : undefined;
}

/** What an agent was last asked to index, with the index as it was then. */
export function requestedSpecIndex(ctx: Ctx, agentId: number): unknown {
  const row = ctx.db
    .prepare(
      `SELECT payload FROM events WHERE agent_id = ? AND type = 'spec_requested' ORDER BY id DESC LIMIT 1`,
    )
    .get(agentId) as { payload: string } | undefined;
  return row && JSON.parse(row.payload);
}

export function hasAgentEvent(ctx: Ctx, agentId: number, type: EventType): boolean {
  return !!ctx.db
    .prepare('SELECT 1 FROM events WHERE agent_id = ? AND type = ?')
    .get(agentId, type);
}

/** The events of these types an agent had, oldest first. */
export function agentEventTypes(
  ctx: Ctx,
  agentId: number,
  types: readonly EventType[],
): EventType[] {
  const rows = ctx.db
    .prepare(
      `SELECT type FROM events WHERE agent_id = ? AND type IN (${types.map(() => '?').join(', ')})
       ORDER BY id`,
    )
    .all(agentId, ...types) as unknown as { type: EventType }[];
  return rows.map(({ type }) => type);
}

/** The agent's last event of these types. */
export function lastAgentEvent(
  ctx: Ctx,
  agentId: number,
  types: readonly EventType[],
): { type: EventType; at: string; note: string | null } | undefined {
  return ctx.db
    .prepare(
      `SELECT type, at, note FROM events WHERE agent_id = ? AND type IN (${types.map(() => '?').join(', ')})
       ORDER BY id DESC LIMIT 1`,
    )
    .get(agentId, ...types) as { type: EventType; at: string; note: string | null } | undefined;
}

/** Token usage of a conversation, as a harness reads it from its transcript. */
export interface TranscriptUsage {
  turns: number;
  input: number;
  cacheRead: number;
  cacheCreation: number;
  output: number;
  // Tokens the model read on its first and last turn: what the agent started from and ended with.
  firstContext: number;
  lastContext: number;
}

// One marker per session and local day, so a day where only a main talked still counts as active.
export function markActive(ctx: Ctx, session: string): void {
  const at = nowIso(ctx);
  ctx.db
    .prepare(
      `INSERT INTO events (session, at, type)
       SELECT ?1, ?2, 'session.active'
       WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ?1) AND NOT EXISTS (
         SELECT 1 FROM events
         WHERE session = ?1 AND type = 'session.active'
           AND date(at, 'localtime') = date(?2, 'localtime')
       )`,
    )
    .run(session, at);
}
