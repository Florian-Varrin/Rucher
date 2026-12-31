import * as z from 'zod/v4';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { stepOfAgent } from './job-steps.ts';
import {
  type Attachment,
  type AttachmentInput,
  attachments as attachmentsSchema,
  fromJsonColumn,
  type Produced,
  produced as producedSchema,
  providerData,
  type ProviderData,
  type RecommendedThen,
  recommendedThen as recommendedThenSchema,
  type Snapshot,
  snapshot,
  toJsonColumn,
} from './agent-json.ts';
import {
  defaultLevel,
  type Level,
  type AgentMode,
  DEFAULT_HARNESS,
  KIND_ALIASES,
  type KindAccess,
  type KindCatalog,
  type KindDefinition,
  kindDefOf,
  ORCHESTRATOR_KIND,
  parseThen,
  RucherError,
  type AgentStopKind,
  type LaunchBrief,
  LaunchBriefSchema,
  type AgentRole,
} from '@rucher/protocol';
import { type Ctx, nowIso } from './context.ts';
import {
  deliverablesOf,
  type EndAgent,
  isVerify,
  onlyCloses,
  statusWhenDone,
  thenOf,
} from './end-steps.ts';
import { requireJob, requireOpenJob } from './jobs.ts';
import { addReference, getReference } from './references.ts';
import { logEvent, type LogEventInput, markActive } from './events.ts';
import { moveSteps, recordSteps } from './step-records.ts';
import { markAgentStarted } from './agent-lines.ts';
import { restartDiscussionTurns } from './discussions.ts';
import { transaction } from './db/transaction.ts';
import { type AgentStatus, isAgentStatus } from './status/model.ts';
import { sanitizeNote } from './status/note.ts';
import { type ObservedRun, observedColumns } from './observed-run.ts';

export const KIND_REQUIRED = 'kind is required: a registered kind, see rucher kinds list';

export type { AgentMode } from '@rucher/protocol';

export function agentMode(
  kindDef: Pick<KindDefinition, 'name' | 'mode' | 'root'>,
  choice: { cold?: boolean | undefined; fork?: boolean | undefined } = {},
): AgentMode {
  if (choice.cold && choice.fork) {
    throw new RucherError('INVALID_KIND', 'Pass cold or fork, not both');
  }
  const mode = choice.cold ? 'cold' : choice.fork ? 'fork' : kindDef.mode;
  if (mode === 'cold' && !kindDef.root) {
    throw new RucherError(
      'INVALID_KIND',
      `${kindDef.name} extends no built-in kind, whose cold agent would run it: launch it as a fork`,
    );
  }
  return mode;
}

// The first access is the default; an isolated space given at launch picks isolated when the kind allows it.
export function accessOf(
  kindDef: Pick<KindDefinition, 'access'>,
  isolatedSpace: string | null | undefined,
): KindAccess {
  return isolatedSpace && kindDef.access.includes('isolated') ? 'isolated' : kindDef.access[0]!;
}

/** The kind as a word, for what names an agent: an orchestrator has none. */
export function kindWord(agent: Pick<Agent, 'kind'>): string {
  return agent.kind ?? ORCHESTRATOR_KIND;
}

// An orchestrator has no space of its own, so it writes nothing.
export function agentAccess(
  agent: Pick<Agent, 'name' | 'kindDef' | 'isolatedSpace'> & Partial<Pick<Agent, 'role'>>,
): KindAccess {
  if (agent.role === 'orchestrator') return 'read-only';
  return accessOf(kindDefOf(agent), agent.isolatedSpace);
}

const NAME_SEPARATOR = /[-_.\s]+/;

function segmentsOf(text: string): string[] {
  return text.toLowerCase().split(NAME_SEPARATOR).filter(Boolean);
}

function kindWords(kinds: KindCatalog): string[] {
  const named = [...kinds.resolved.values()].map((kind) => [kind.name, kind.value.abbr]);
  // Longest first, so a kind of several words wins over one of its own words.
  return [...named.flat(), ...KIND_ALIASES]
    .filter((word): word is string => Boolean(word))
    .sort((left, right) => segmentsOf(right).length - segmentsOf(left).length);
}

function wordAt(segments: string[], word: string): number {
  const wanted = segmentsOf(word);
  return segments.findIndex((_, index) =>
    wanted.every((segment, offset) => segments[index + offset] === segment),
  );
}

// An agent keeps its name when promoted, so a kind in its name would turn false.
export function kindWordIn(name: string, kinds: KindCatalog): string | undefined {
  const segments = segmentsOf(name);
  return kindWords(kinds).find((word) => wordAt(segments, word) !== -1);
}

// No catalog, no kind words to check.
export function checkAgentName(name: string, kinds?: KindCatalog): void {
  if (!kinds) return;
  const word = kindWordIn(name, kinds);
  if (word) throw new RucherError('INVALID_NAME', kindInNameText(name, word, kinds));
}

function kindInNameText(name: string, word: string, kinds: KindCatalog): string {
  const segments = segmentsOf(name);
  const at = wordAt(segments, word);
  segments.splice(at, segmentsOf(word).length);
  const rest = segments.join('-');
  const example = rest && !kindWordIn(rest, kinds) ? rest : 'cache-ttl';
  return `Agent name "${name}" holds the kind word "${word}", but an agent keeps its name when promoted: name it after its task, like "${example}"`;
}

const MAIN_TARGET = /^main(?::(.+))?$/;

export function mainTargetRange(target: string): string | null | undefined {
  const match = MAIN_TARGET.exec(target);
  return match ? (match[1]?.trim() ?? null) : undefined;
}

/** The target of a plan step that reads everything its job integrated. */
export const JOB_TARGET = 'job';

/** The agent a target names, when it names one. */
export function agentTarget(target: string | null | undefined): string | undefined {
  if (!target || target === JOB_TARGET || mainTargetRange(target) !== undefined) return undefined;
  return target;
}

/** A target that names no agent, in words. */
export function targetWords(target: string): string | undefined {
  if (target === JOB_TARGET) return 'the whole job';
  return mainTargetRange(target) || undefined;
}

export type AgentContext = 'fork' | 'cold';

export interface AgentStop {
  kind: AgentStopKind;
  cause: string;
  since: string;
}

export interface Agent {
  id: number;
  session: string;
  name: string;
  role: AgentRole;
  // Null for an orchestrator only.
  kind: string | null;
  promotedFrom: string | null;
  // The agent whose work it takes, or main[:<range>], when its kind takes a target.
  target: string | null;
  // Another open agent of the session this one waits on; the view holds it until that one closes.
  blockedOn: string | null;
  task: string | null;
  status: AgentStatus;
  note: string | null;
  reportPath: string | null;
  // Where it writes without touching the checkout, made by its domain's provider.
  isolatedSpace: string | null;
  // What the provider keeps about it; Carnet never reads inside.
  providerData: ProviderData | null;
  sandbox: string | null;
  queueOrder: number | null;
  // Put off: to the end of the queue, or until `laterAfter` has handed in or closed (then recalled).
  later: 'plain' | 'after' | 'recalled' | null;
  laterAfter: string | null;
  harnessAgentId: string | null;
  pendingStatus: AgentStatus | null;
  doneAt: string | null;
  startedAt: string;
  updatedAt: string;
  // When the status last changed, so Waiting on the user can put the longest waiting first.
  statusSince: string;
  harness: string | null;
  model: string | null;
  // The harness's own id for the agent: an SDK session, a Grok Build agent.
  harnessRef: string | null;
  // The resolved kind as launched or last promoted, so a kind edited later never changes it.
  kindDef: Snapshot | null;
  context: AgentContext | null;
  mission: string | null;
  attachments: Attachment[] | null;
  produced: Produced | null;
  recommendedThen: RecommendedThen | null;
  // Why its environment stopped it, while it waits blocked.
  blockedCause: string | null;
  // Set only on a running agent that nothing runs.
  stopped: AgentStop | null;
  // Its own level, else the one of its kind.
  level: Level;
  ownLevel: Level | null;
  waitingForRoomSince: string | null;
  effort: string | null;
  // A fork waiting for its main's turn; kept across a server restart.
  deferred: boolean;
  // It ended with nothing changed in its isolated space.
  nothingToApply: boolean;
  // Every question is answered, one at least since it ended: it has not read the answers.
  answered: boolean;
  // One of those answers is not the recommendation it was asked with.
  answerDiffers: boolean;
  committed: boolean;
  // Some finding is still to decide, or put off.
  openFindings: boolean;
  job: number | null;
}

export interface StartAgentInput {
  name: string;
  task: string;
  kind: string;
  target?: string | undefined;
  isolatedSpace?: string | undefined;
  providerData?: ProviderData | undefined;
  // Absolute, under the run directory's sandboxes folder.
  sandbox?: string | undefined;
  context?: AgentContext | undefined;
  mission?: string | undefined;
  attachments?: Attachment[] | undefined;
  kindDef?: Snapshot | undefined;
  // The kinds whose names and abbrs the name may not hold; the built-ins when absent.
  kinds?: KindCatalog | undefined;
  harness?: string | undefined;
  model?: string | undefined;
  effort?: string | undefined;
  // It loops with its target, whatever that agent's kind.
  onLoop?: boolean | undefined;
  // Allows the target `job`, which only a plan step's caller can give it what to read for.
  wholeJob?: boolean | undefined;
  job?: number | undefined;
  // The agent this new one takes over from: recorded in the journal and shown on the line.
  origin?: AgentOrigin | undefined;
  // What the brief adds to the mission.
  brief?: StoredBrief | undefined;
  // The preset as it was at launch, so editing or removing its file changes nothing.
  preset?: Snapshot | undefined;
  // Only when the launch names one: else the kind's.
  level?: Level | undefined;
  // Why the agent runs on what it does, kept in its first journal entry.
  sources?: Snapshot | undefined;
}

export interface AgentOrigin {
  kind: string;
  agent: string;
}

export interface UpdateAgentInput {
  status: AgentStatus;
  // Undefined keeps the current note; null clears it.
  note?: string | null | undefined;
  reportPath?: string | undefined;
  // Undefined keeps the current blocker; null clears it.
  blockedOn?: string | null | undefined;
}

export interface FinishAgentInput {
  reportPath: string;
  hasQuestions: boolean;
  produced?: Produced | undefined;
  recommendedThen?: RecommendedThen | undefined;
  // Ends blocked by its environment instead of handing work in.
  blockedCause?: string | undefined;
  nothingToApply?: boolean | undefined;
}

export interface ListAgentsOptions {
  includeClosed?: boolean;
}

export interface AgentRow {
  id: number;
  session: string;
  name: string;
  role: AgentRole;
  kind: string | null;
  promoted_from: string | null;
  target: string | null;
  blocked_on: string | null;
  task: string | null;
  status: AgentStatus;
  note: string | null;
  report_path: string | null;
  isolated_space: string | null;
  provider_data: string | null;
  sandbox: string | null;
  queue_order: number | null;
  later: 'plain' | 'after' | 'recalled' | null;
  later_after: string | null;
  harness_agent_id: string | null;
  pending_status: AgentStatus | null;
  done_at: string | null;
  started_at: string;
  updated_at: string;
  status_since: string | null;
  harness: string | null;
  model: string | null;
  harness_ref: string | null;
  kind_def: string | null;
  context: AgentContext | null;
  mission: string | null;
  attachments: string | null;
  produced: string | null;
  recommended_then: string | null;
  blocked_cause: string | null;
  stop_kind: AgentStopKind | null;
  stop_cause: string | null;
  stopped_at: string | null;
  effort: string | null;
  level: Level | null;
  waiting_for_room_since: string | null;
  queued_waits_since: string | null;
  deferred: number;
  nothing_to_apply: number;
  answered?: number;
  answers_since_end?: string;
  committed?: number;
  open_findings?: number;
  job: number | null;
}

function comparable(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\(recommended\)$/, '')
    .trim();
}

function differs(answers: string | undefined): boolean {
  const pairs = JSON.parse(answers ?? '[]') as [string, string][];
  return pairs.some(
    ([recommendation, answer]) => comparable(answer) !== comparable(recommendation),
  );
}

/** The level a promoted agent keeps of its own: only one above its new kind's. */
export function keptLevel(
  agent: Agent,
  access: readonly KindAccess[],
  kindLevel?: Level,
): Level | undefined {
  const own = agent.ownLevel;
  return own !== null && own > defaultLevel(access, kindLevel) ? own : undefined;
}

export function toAgent(row: AgentRow): Agent {
  const kindDef = fromJsonColumn(snapshot, row.kind_def);
  const access = (kindDef?.['access'] ?? []) as KindAccess[];
  return {
    id: Number(row.id),
    session: row.session,
    name: row.name,
    role: row.role,
    kind: row.kind,
    promotedFrom: row.promoted_from,
    target: row.target,
    blockedOn: row.blocked_on,
    task: row.task,
    status: row.status,
    note: row.note,
    reportPath: row.report_path,
    isolatedSpace: row.isolated_space,
    providerData: fromJsonColumn(providerData, row.provider_data),
    sandbox: row.sandbox,
    queueOrder: row.queue_order,
    later: row.later ?? null,
    laterAfter: row.later_after ?? null,
    harnessAgentId: row.harness_agent_id,
    pendingStatus: row.pending_status,
    doneAt: row.done_at,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    statusSince: row.status_since ?? row.updated_at,
    harness: row.harness,
    model: row.model,
    harnessRef: row.harness_ref,
    kindDef,
    context: row.context,
    mission: row.mission,
    attachments: fromJsonColumn(attachmentsSchema, row.attachments),
    produced: fromJsonColumn(producedSchema, row.produced),
    recommendedThen: fromJsonColumn(recommendedThenSchema, row.recommended_then),
    blockedCause: row.blocked_cause,
    stopped:
      row.stop_kind === null
        ? null
        : { kind: row.stop_kind, cause: row.stop_cause!, since: row.stopped_at! },
    level: row.level ?? defaultLevel(access, kindDef?.['level'] as Level | undefined),
    ownLevel: row.level,
    waitingForRoomSince: row.waiting_for_room_since ?? row.queued_waits_since ?? null,
    effort: row.effort ?? null,
    deferred: row.deferred === 1,
    nothingToApply: row.nothing_to_apply === 1,
    answered: row.answered === 1,
    answerDiffers: differs(row.answers_since_end),
    committed: row.committed === 1,
    openFindings: row.open_findings === 1,
    job: row.job === null ? null : Number(row.job),
  };
}

/** An agent's place in the queue for room; its owner adds what it starts from. */
export interface RoomEntry {
  // Set once the agent has to wait.
  waitsSince?: string | undefined;
}

export function keepRoomEntry(ctx: Ctx, id: number, entry: RoomEntry | null): void {
  // A status change ends the wait noted on the row, not the one of the place in the queue.
  ctx.db
    .prepare('UPDATE agents SET queued_waits_since = ? WHERE id = ?')
    .run(entry?.waitsSince ?? null, id);
  if (entry === null) ctx.db.prepare('DELETE FROM room_queue WHERE agent_id = ?').run(id);
  else {
    ctx.db
      .prepare(
        `INSERT INTO room_queue (agent_id, entry) VALUES (?, ?)
         ON CONFLICT (agent_id) DO UPDATE SET entry = excluded.entry`,
      )
      .run(id, JSON.stringify(entry));
  }
}

/** In every workspace: the places kept for agents not closed, oldest agent first. */
export function listRoomEntries(ctx: Ctx): { id: number; session: string; entry: RoomEntry }[] {
  const rows = ctx.db
    .prepare(
      `SELECT agents.id, agents.session, room_queue.entry FROM room_queue
       JOIN agents ON agents.id = room_queue.agent_id
       WHERE agents.status != 'closed' ORDER BY agents.id`,
    )
    .all() as unknown as { id: number; session: string; entry: string }[];
  return rows.map(({ id, session, entry }) => ({
    id,
    session,
    entry: JSON.parse(entry) as RoomEntry,
  }));
}

/** A message an agent has not read; its owner says what it holds. */
export interface KeptMessage {
  agentId: number;
  session: string;
  id: string;
  entry: unknown;
}

/** Writes it, in the place of `replaces`; one written again keeps its turn. */
export function keepAgentMessage(
  ctx: Ctx,
  agentId: number,
  id: string,
  entry: unknown,
  replaces: readonly string[] = [],
): void {
  ctx.db
    .prepare(
      `INSERT INTO agent_messages (agent_id, id, entry) VALUES (?, ?, ?)
       ON CONFLICT (agent_id, id) DO UPDATE SET entry = excluded.entry`,
    )
    .run(agentId, id, JSON.stringify(entry));
  for (const replaced of replaces) dropAgentMessage(ctx, agentId, replaced);
}

export function dropAgentMessage(ctx: Ctx, agentId: number, id: string): void {
  ctx.db.prepare('DELETE FROM agent_messages WHERE agent_id = ? AND id = ?').run(agentId, id);
}

export function dropAgentMessages(ctx: Ctx, agentId: number): void {
  ctx.db.prepare('DELETE FROM agent_messages WHERE agent_id = ?').run(agentId);
}

/** In every workspace, in the order they were sent. */
export function listAgentMessages(ctx: Ctx): KeptMessage[] {
  const rows = ctx.db
    .prepare(
      `SELECT m.agent_id, agents.session, m.id, m.entry FROM agent_messages m
       JOIN agents ON agents.id = m.agent_id ORDER BY m.seq`,
    )
    .all() as unknown as { agent_id: number; session: string; id: string; entry: string }[];
  return rows.map(({ agent_id, session, id, entry }) => ({
    agentId: Number(agent_id),
    session,
    id,
    entry: JSON.parse(entry) as unknown,
  }));
}

export const REPORTING_NOTE = 'reporting';
export const PUBLISH_FALLBACK_MILLISECONDS = 120_000;

const CLEAR_STOP_SET = 'stop_kind = NULL, stop_cause = NULL, stopped_at = NULL';
const CLEAR_WAIT_SET = 'waiting_for_room_since = NULL';

// A pin, a Later, a waiting age, a stop and a wait for room belong to one status: all reset when it changes.
function statusChangeSql(next: string): string {
  return `status_since = CASE WHEN status = ${next} THEN status_since ELSE ? END,
    queue_order = CASE WHEN status = ${next} THEN queue_order ELSE NULL END,
    later = CASE WHEN status = ${next} THEN later ELSE NULL END,
    later_after = CASE WHEN status = ${next} THEN later_after ELSE NULL END,
    stop_kind = CASE WHEN status = ${next} THEN stop_kind ELSE NULL END,
    stop_cause = CASE WHEN status = ${next} THEN stop_cause ELSE NULL END,
    stopped_at = CASE WHEN status = ${next} THEN stopped_at ELSE NULL END,
    waiting_for_room_since = CASE WHEN status = ${next} THEN waiting_for_room_since ELSE NULL END`;
}

function statusChangeArgs(next: string, at: string): string[] {
  return [next, at, next, next, next, next, next, next, next];
}

// Closing ends every pending step too: a stray pending_status would reopen the agent on the next read.
const CLOSE_SET = `status = 'closed', pending_status = NULL, queue_order = NULL, later = NULL,
  later_after = NULL, blocked_on = NULL, ${CLEAR_STOP_SET}, ${CLEAR_WAIT_SET}, status_since = ?, updated_at = ?`;

// What an orchestrator read in a turn that never ended has been read by nobody.
function restoreUnread(db: DatabaseSync, session: string, job: number): void {
  db.prepare(
    `UPDATE main_context SET delivered_at = NULL, via = NULL
     WHERE session = ? AND via = 'lead' AND text IS NULL
       AND (agent_id IN (SELECT id FROM agents WHERE session = ? AND job = ?)
         OR json_extract(data, '$.job') = ?)`,
  ).run(session, session, job, job);
}

// `where` is a constant SQL clause; its values are bound through `params`, never inlined.
export function closeAgentsWhere(
  db: DatabaseSync,
  where: string,
  params: SQLInputValue[],
  at: string,
): number {
  return transaction(db, () => {
    const closing = db
      .prepare(`SELECT id, session, job, role FROM agents WHERE status != 'closed' AND (${where})`)
      .all(...params) as unknown as {
      id: number;
      session: string;
      job: number | null;
      role: string;
    }[];
    const closed = db
      .prepare(`UPDATE agents SET ${CLOSE_SET} WHERE status != 'closed' AND (${where})`)
      .run(at, at, ...params).changes;
    for (const { id } of closing) recordSteps(db, Number(id), at);
    for (const { session, job, role } of closing) {
      if (role === 'orchestrator' && job !== null) restoreUnread(db, session, Number(job));
    }
    return Number(closed);
  });
}

export function moveAgentStatus(
  ctx: Ctx,
  id: number,
  status: AgentStatus,
  note: string | null,
): void {
  const at = nowIso(ctx);
  ctx.db
    .prepare(
      `UPDATE agents SET status = ?, note = ?, ${statusChangeSql('?')}, updated_at = ?
       WHERE id = ?`,
    )
    .run(status, note, ...statusChangeArgs(status, at), at, id);
  recordSteps(ctx.db, id, at);
}

/**
 * Records that nothing runs an agent whose work is not finished. No date of activity moves: noticing
 * a stop is no work of the session. The first stop of a kind keeps its cause and date.
 */
export function markAgentStopped(
  ctx: Ctx,
  id: number,
  { kind, cause }: { kind: AgentStopKind; cause: string },
): Agent {
  return transaction(ctx, () => {
    const { changes } = ctx.db
      .prepare(
        `UPDATE agents SET stop_kind = ?, stop_cause = ?, stopped_at = ?, ${CLEAR_WAIT_SET}
         WHERE id = ? AND status = 'running' AND pending_status IS NULL AND stop_kind IS NOT ?`,
      )
      .run(kind, sanitizeNote(cause), nowIso(ctx), id, kind);
    const agent = agentById(ctx, id);
    // No later failure is this start's; a deferred one still starts by itself.
    if (changes && !agent.deferred) markAgentStarted(ctx, agent.session, agent.name);
    return agent;
  });
}

export function clearAgentStop(ctx: Ctx, id: number): void {
  ctx.db
    .prepare(`UPDATE agents SET ${CLEAR_STOP_SET} WHERE id = ? AND stop_kind IS NOT NULL`)
    .run(id);
}

/** Records that an agent waits for the machine to have room; the first date is kept. */
export function markAgentWaitingForRoom(ctx: Ctx, id: number): Agent {
  ctx.db
    .prepare(
      `UPDATE agents SET waiting_for_room_since = ?
       WHERE id = ? AND status = 'running' AND pending_status IS NULL
         AND waiting_for_room_since IS NULL`,
    )
    .run(nowIso(ctx), id);
  return agentById(ctx, id);
}

export function clearAgentWaitingForRoom(ctx: Ctx, id: number): void {
  ctx.db.prepare(`UPDATE agents SET ${CLEAR_WAIT_SET} WHERE id = ?`).run(id);
}

export function publishPending(
  ctx: Ctx,
  id: number,
  payload?: Record<string, unknown>,
  keepOpen = false,
): void {
  const row = ctx.db
    .prepare('SELECT session, name, pending_status, report_path FROM agents WHERE id = ?')
    .get(id) as Pick<AgentRow, 'session' | 'name' | 'pending_status' | 'report_path'> | undefined;
  if (!row?.pending_status) return;
  ctx.db
    .prepare(
      `UPDATE agents SET status = pending_status, pending_status = NULL, note = NULL,
         ${statusChangeSql('pending_status')}, updated_at = ?
       WHERE id = ? AND status != 'closed'`,
    )
    .run(nowIso(ctx), nowIso(ctx), id);
  recordSteps(ctx.db, id, nowIso(ctx), true);
  logEvent(ctx, row.session, {
    type: 'finished',
    agent: row.name,
    agentId: id,
    link: row.report_path ?? undefined,
    payload,
  });
  if (!keepOpen) closeCleanVerify(ctx, id);
}

// A verification with nothing to triage or to apply waits for nobody.
function closeCleanVerify(ctx: Ctx, id: number): void {
  const agent = agentById(ctx, id);
  if (agent.status !== 'review' || !isVerify(agent) || !onlyCloses(agent)) return;
  closeAgent(ctx, agent.session, agent.name, {
    type: 'triaged',
    note: 'nothing to triage or apply',
    link: agent.reportPath ?? undefined,
  });
}

// Covers a paired fork whose SubagentStop never arrives (crash, hook timeout).
export function sweepOverdue(ctx: Ctx, session?: string): Pick<Agent, 'id' | 'session'>[] {
  const before = new Date(ctx.now().getTime() - PUBLISH_FALLBACK_MILLISECONDS).toISOString();
  const scope =
    session === undefined
      ? 'session IN (SELECT id FROM sessions WHERE workspace IS ?)'
      : 'session = ?';
  const rows = ctx.db
    .prepare(
      `SELECT id, session FROM agents WHERE ${scope} AND pending_status IS NOT NULL AND done_at <= ? AND status != 'closed'`,
    )
    .all(session ?? ctx.workspace, before) as unknown as Pick<AgentRow, 'id' | 'session'>[];
  for (const row of rows) publishPending(ctx, Number(row.id));
  return rows.map((row) => ({ id: Number(row.id), session: row.session }));
}

const AGENT_COLUMNS = `agents.*, (
    EXISTS (SELECT 1 FROM agent_questions
      WHERE agent_id = agents.id AND answered_at >= agents.done_at)
    AND NOT EXISTS (SELECT 1 FROM agent_questions WHERE agent_id = agents.id AND answer IS NULL)
  ) AS answered, (
    SELECT json_group_array(json_array(recommendation, answer)) FROM agent_questions
    WHERE agent_id = agents.id AND answered_at >= agents.done_at
  ) AS answers_since_end, EXISTS (
    SELECT 1 FROM events WHERE agent_id = agents.id AND type = 'committed'
  ) AS committed, EXISTS (
    SELECT 1 FROM review_findings WHERE agent_id = agents.id
      AND (decision IS NULL OR decision IN ('fix', 'deferred'))
  ) AS open_findings`;

// Closed agents keep their rows, so a name can match several: the open one, else the latest.
export const AGENT_BY_NAME_SQL = `SELECT ${AGENT_COLUMNS} FROM agents WHERE session = ? AND name = ?
  ORDER BY status = 'closed', id DESC LIMIT 1`;

export function getAgent(ctx: Ctx, session: string, name: string): Agent | undefined {
  const row = ctx.db.prepare(AGENT_BY_NAME_SQL).get(session, name) as AgentRow | undefined;
  return row && toAgent(row);
}

export function agentIdOf(ctx: Ctx, session: string, name: string): number | undefined {
  const row = ctx.db.prepare(AGENT_BY_NAME_SQL).get(session, name) as AgentRow | undefined;
  return row && Number(row.id);
}

export function requireAgentId(ctx: Ctx, session: string, name: string): number {
  const id = agentIdOf(ctx, session, name);
  if (id === undefined)
    throw new RucherError('AGENT_NOT_FOUND', `No agent "${name}" in this session`);
  return id;
}

export function getAgentById(ctx: Ctx, id: number): Agent | undefined {
  const row = ctx.db.prepare(`SELECT ${AGENT_COLUMNS} FROM agents WHERE id = ?`).get(id) as
    | AgentRow
    | undefined;
  return row && toAgent(row);
}

function agentById(ctx: Ctx, id: number): Agent {
  const agent = getAgentById(ctx, id);
  if (!agent) throw new RucherError('AGENT_NOT_FOUND', `No agent with id ${id}`);
  return agent;
}

export function requireAgent(ctx: Ctx, session: string, name: string): Agent {
  const agent = getAgent(ctx, session, name);
  if (!agent) throw new RucherError('AGENT_NOT_FOUND', `No agent "${name}" in this session`);
  return agent;
}

// A target is a finished diff: a running agent is still moving, a closed one is already in main.
// A loop step works with any open agent, whatever it hands in.
function checkTarget(
  ctx: Ctx,
  session: string,
  target: string,
  anyAgent = false,
  wholeJob = false,
): string | null {
  if (mainTargetRange(target) !== undefined) return null;
  if (wholeJob && target === JOB_TARGET) return null;
  const agent = getAgent(ctx, session, target);
  if (!agent || (!anyAgent && agentAccess(agent) !== 'isolated')) {
    return `Target "${target}" is no agent of this session working in an isolated space; use its name, or main[:<range>]`;
  }
  if (agent.status === 'running') return `Target "${target}" is still running`;
  if (agent.status === 'closed') {
    return `Target "${target}" is closed; target main[:<range>] instead`;
  }
  return null;
}

/** Why this kind cannot take the given target; null when it can. */
export function targetProblem(
  ctx: Ctx,
  session: string,
  kind: string,
  kindDef: Pick<KindDefinition, 'target'>,
  raw: string | undefined,
  anyAgent = false,
  wholeJob = false,
): string | null {
  const target = raw?.trim() || null;
  if (kindDef.target === 'required' && !target) {
    return `A ${kind} agent needs a target: an agent with an isolated space, or main[:<range>]`;
  }
  if (kindDef.target === 'none' && target) return `A ${kind} agent takes no target`;
  return target ? checkTarget(ctx, session, target, anyAgent, wholeJob) : null;
}

/** The checked target an agent of this kind takes, or null when none was given. */
function targetFor(
  ctx: Ctx,
  session: string,
  kind: string,
  kindDef: KindDefinition,
  raw: string | undefined,
  anyAgent = false,
  wholeJob = false,
): string | null {
  const problem = targetProblem(ctx, session, kind, kindDef, raw, anyAgent, wholeJob);
  if (problem) throw new RucherError('INVALID_TARGET', problem);
  return raw?.trim() || null;
}

export interface StartOrchestratorInput {
  name: string;
  job: number;
  task?: string | undefined;
  context?: AgentContext | undefined;
  mission?: string | undefined;
  harness?: string | undefined;
  model?: string | undefined;
  effort?: string | undefined;
  level?: Level | undefined;
  kinds?: KindCatalog | undefined;
}

/** A job's leader: an agent with no kind, no deliverable and no space of its own; one per job. */
export function startOrchestrator(ctx: Ctx, session: string, input: StartOrchestratorInput): Agent {
  const name = sanitizeNote(input.name);
  checkAgentName(name, input.kinds);
  const existing = getAgent(ctx, session, name);
  if (existing && existing.status !== 'closed') {
    throw new RucherError('AGENT_EXISTS', `Agent "${name}" is already open in this session`);
  }
  // A closed job too: the insert opens it again.
  requireJob(ctx, session, input.job);
  const leads = listAgents(ctx, session).find(
    (agent) => agent.role === 'orchestrator' && agent.job === input.job,
  );
  if (leads) {
    throw new RucherError('AGENT_EXISTS', `Job ${input.job} already has ${leads.name} to lead it`);
  }
  const at = nowIso(ctx);
  const result = ctx.db
    .prepare(
      `INSERT INTO agents (session, name, role, task, status, started_at, updated_at, status_since,
         harness, model, effort, context, mission, job, level)
       VALUES (?, ?, 'orchestrator', ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      session,
      name,
      input.task ?? null,
      at,
      at,
      at,
      input.harness ?? DEFAULT_HARNESS,
      input.model ?? null,
      input.effort ?? null,
      input.context ?? null,
      input.mission?.trim() || null,
      input.job,
      input.level ?? null,
    );
  const id = Number(result.lastInsertRowid);
  logEvent(ctx, session, { type: 'started', agent: name, agentId: id, note: input.task });
  return agentById(ctx, id);
}

export function startAgent(ctx: Ctx, session: string, input: StartAgentInput): Agent {
  const name = sanitizeNote(input.name);
  checkAgentName(name, input.kinds);
  const kind = input.kind;
  if (!kind) throw new RucherError('INVALID_KIND', KIND_REQUIRED);
  if (!input.kindDef) throw new RucherError('INVALID_KIND', `${name} has no kind definition`);
  const kindDef = kindDefOf({ name, kindDef: input.kindDef });
  if (input.isolatedSpace && !kindDef.access.includes('isolated')) {
    throw new RucherError(
      'INVALID_KIND',
      `A ${kind} agent is read-only and takes no isolated space: start ${name} with a kind whose access allows isolated, or promote it with agent_promote`,
    );
  }
  const onLoop = input.onLoop ?? false;
  const target = targetFor(ctx, session, kind, kindDef, input.target, onLoop, input.wholeJob);
  if (input.sandbox)
    checkSandbox(ctx, session, name, accessOf(kindDef, input.isolatedSpace), input.sandbox);
  const existing = getAgent(ctx, session, name);
  if (existing && existing.status !== 'closed') {
    throw new RucherError('AGENT_EXISTS', `Agent "${name}" is already open in this session`);
  }
  if (input.job !== undefined) requireOpenJob(ctx, session, input.job);
  const at = nowIso(ctx);
  const result = ctx.db
    .prepare(
      `INSERT INTO agents (session, name, kind, target, task, status, isolated_space, provider_data,
         sandbox, started_at, updated_at, status_since, harness, model, effort, context, mission,
         attachments, kind_def, job, level)
       VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      session,
      name,
      kind,
      target,
      input.task,
      input.isolatedSpace ?? null,
      toJsonColumn(providerData, input.providerData, 'provider_data'),
      input.sandbox ?? null,
      at,
      at,
      at,
      input.harness ?? DEFAULT_HARNESS,
      input.model ?? null,
      input.effort ?? null,
      input.context ?? (kindDef.mode === 'cold' ? 'cold' : null),
      input.mission?.trim() || null,
      toJsonColumn(attachmentsSchema, input.attachments, 'attachments'),
      toJsonColumn(snapshot, input.kindDef, 'kind_def'),
      input.job ?? null,
      input.level ?? null,
    );
  const id = Number(result.lastInsertRowid);
  logEvent(ctx, session, {
    type: 'started',
    agent: name,
    agentId: id,
    note: input.task,
    ...(input.origin || input.preset || input.sources || input.brief
      ? {
          payload: {
            origin: input.origin,
            preset: input.preset,
            sources: input.sources,
            brief: input.brief,
          },
        }
      : {}),
  });
  return agentById(ctx, id);
}

// Agents named in attachments resolve in this session, a closed one included: a review is closed
// by the triage that spawns agents for its findings.
export function resolveAttachments(
  ctx: Ctx,
  session: string,
  inputs: readonly AttachmentInput[],
  runDirectory?: string,
): Attachment[] {
  const idOf = (agent: number | string): number =>
    typeof agent === 'number' ? agent : requireAgentId(ctx, session, agent);
  return inputs.map((input): Attachment => {
    switch (input.type) {
      case 'doc':
        return {
          type: 'ref',
          id: addReference(ctx, session, { path: input.path, scope: 'agent', runDirectory }).id,
          ...(input.lines ? { lines: input.lines } : {}),
        };
      case 'ref': {
        const reference = getReference(ctx, input.id);
        if (reference?.session !== session || reference.removedAt) {
          throw new RucherError('INVALID_ATTACHMENT', `No reference ${input.id} in this session`);
        }
        return input;
      }
      case 'deliverable':
      case 'for_main':
        return { ...input, agent: idOf(input.agent) };
      case 'findings': {
        const review = getAgentById(ctx, idOf(input.review));
        if (!review || review.session !== session || !producesFindings(review)) {
          throw new RucherError(
            'INVALID_ATTACHMENT',
            `Findings come from an agent of this session that reports them, not ${String(input.review)}`,
          );
        }
        return { ...input, review: review.id };
      }
    }
  });
}

// Adds to what an open agent starts from, skipping what it already has.
export function addAttachments(ctx: Ctx, id: number, added: readonly Attachment[]): Agent {
  const agent = agentById(ctx, id);
  const current = agent.attachments ?? [];
  const known = new Set(current.map((attachment) => JSON.stringify(attachment)));
  const next = [
    ...current,
    ...added.filter((attachment) => !known.has(JSON.stringify(attachment))),
  ];
  ctx.db
    .prepare('UPDATE agents SET attachments = ? WHERE id = ?')
    .run(toJsonColumn(attachmentsSchema, next, 'attachments'), id);
  return agentById(ctx, id);
}

function producesFindings(agent: Agent): boolean {
  if (agent.role === 'orchestrator') return false;
  const produces = kindDefOf(agent).produces;
  const possible = Array.isArray(produces) ? produces : produces.declared;
  return possible === 'all' || possible.includes('findings');
}

// A sandbox is where a read-only agent may write; an isolated agent has its isolated space.
function checkSandbox(
  ctx: Ctx,
  session: string,
  name: string,
  access: KindAccess,
  sandbox: string,
): void {
  if (access !== 'read-only') {
    throw new RucherError(
      'INVALID_KIND',
      `Only a read-only agent gets a sandbox; ${name} works in an isolated space`,
    );
  }
  const holder = ctx.db
    .prepare(
      `SELECT agents.name FROM agents JOIN sessions ON sessions.id = agents.session
       WHERE agents.sandbox = ? AND sessions.workspace = (SELECT workspace FROM sessions WHERE id = ?)
         AND NOT (agents.session = ? AND agents.name = ? AND agents.status != 'closed')`,
    )
    .get(sandbox, session, session, name) as { name: string } | undefined;
  if (holder) {
    throw new RucherError('INVALID_SANDBOX', `${sandbox} is already the sandbox of ${holder.name}`);
  }
}

export function setAgentProviderData(ctx: Ctx, id: number, data: ProviderData): Agent {
  ctx.db
    .prepare('UPDATE agents SET provider_data = ?, updated_at = ? WHERE id = ?')
    .run(toJsonColumn(providerData, data, 'provider_data'), nowIso(ctx), id);
  return agentById(ctx, id);
}

// Cleared once the folder is gone, so a later agent may take the same path.
// The agent's conversation on its harness, to resume it there.
export function setAgentHarnessRef(ctx: Ctx, id: number, harnessRef: string | null): Agent {
  agentById(ctx, id);
  ctx.db.prepare('UPDATE agents SET harness_ref = ? WHERE id = ?').run(harnessRef, id);
  return agentById(ctx, id);
}

export function setAgentEffort(ctx: Ctx, id: number, effort: string | null): Agent {
  agentById(ctx, id);
  ctx.db.prepare('UPDATE agents SET effort = ? WHERE id = ?').run(effort, id);
  return agentById(ctx, id);
}

/** True when the row changed. */
export function recordAgentRun(ctx: Ctx, id: number, run: ObservedRun): boolean {
  const columns = observedColumns(agentById(ctx, id), run);
  if (!columns) return false;
  ctx.db
    .prepare('UPDATE agents SET model = ?, effort = ? WHERE id = ?')
    .run(columns.model, columns.effort, id);
  return true;
}

export function setAgentDeferred(ctx: Ctx, id: number, deferred: boolean): Agent {
  agentById(ctx, id);
  ctx.db.prepare('UPDATE agents SET deferred = ? WHERE id = ?').run(deferred ? 1 : 0, id);
  return agentById(ctx, id);
}

export function checkAgentInSession(ctx: Ctx, session: string, agentId: number): void {
  const row = ctx.db.prepare('SELECT session FROM agents WHERE id = ?').get(agentId) as
    | { session: string }
    | undefined;
  if (row?.session !== session) {
    throw new RucherError('AGENT_NOT_FOUND', `No agent with id ${agentId} in session ${session}`);
  }
}

/** The sandbox goes on with another agent; the first no longer holds it. */
export function moveSandbox(ctx: Ctx, from: number, to: number): void {
  ctx.db
    .prepare('UPDATE agents SET sandbox = (SELECT sandbox FROM agents WHERE id = ?) WHERE id = ?')
    .run(from, to);
  clearSandbox(ctx, from);
}

export function clearSandbox(ctx: Ctx, id: number): void {
  ctx.db.prepare('UPDATE agents SET sandbox = NULL WHERE id = ?').run(id);
}

// Without a session: every session of the workspace.
export function closedSandboxes(
  ctx: Ctx,
  session?: string,
): { id: number; session: string; name: string; sandbox: string }[] {
  const where = session
    ? 'agents.session = ?'
    : 'agents.session IN (SELECT id FROM sessions WHERE workspace = ?)';
  return ctx.db
    .prepare(
      `SELECT id, session, name, sandbox FROM agents
       WHERE ${where} AND status = 'closed' AND sandbox IS NOT NULL`,
    )
    .all(session ?? ctx.workspace) as unknown as {
    id: number;
    session: string;
    name: string;
    sandbox: string;
  }[];
}

function checkBlocker(ctx: Ctx, session: string, name: string, blocker: string): void {
  if (blocker === name) {
    throw new RucherError('INVALID_BLOCKER', `Agent "${name}" can't wait on itself`);
  }
  const seen = new Set([name]);
  let current = getAgent(ctx, session, blocker);
  if (!current || current.status === 'closed') {
    throw new RucherError('INVALID_BLOCKER', `"${blocker}" is not an open agent of this session`);
  }
  while (current?.blockedOn && current.status !== 'closed') {
    if (seen.has(current.blockedOn)) {
      throw new RucherError(
        'INVALID_BLOCKER',
        `"${blocker}" already waits on "${name}", directly or through another agent`,
      );
    }
    seen.add(current.name);
    current = getAgent(ctx, session, current.blockedOn);
  }
}

export function updateAgent(
  ctx: Ctx,
  session: string,
  name: string,
  input: UpdateAgentInput,
): Agent {
  const current = requireAgent(ctx, session, name);
  if (!isAgentStatus(input.status) || input.status === 'closed') {
    throw new RucherError(
      'INVALID_STATUS',
      `Invalid agent status "${input.status}"; use agent_drop to close`,
    );
  }
  let note: string | null;
  if (input.note !== undefined) note = input.note === null ? null : sanitizeNote(input.note);
  else note = current.status === 'running' && input.status !== 'running' ? null : current.note;
  let blockedOn = current.blockedOn;
  if (input.blockedOn !== undefined) {
    blockedOn = input.blockedOn === null ? null : sanitizeNote(input.blockedOn);
    if (blockedOn) checkBlocker(ctx, session, name, blockedOn);
  }
  if (current.pendingStatus) publishPending(ctx, current.id, undefined, true);
  ctx.db
    .prepare(
      `UPDATE agents SET note = ?, ${statusChangeSql('?')}, status = ?,
         report_path = COALESCE(?, report_path), blocked_on = ?, updated_at = ?,
         blocked_cause = CASE WHEN ? = 'blocked' THEN blocked_cause END,
         nothing_to_apply =
           CASE WHEN ? IN ('running', 'apply', 'test') THEN 0 ELSE nothing_to_apply END
       WHERE id = ?`,
    )
    .run(
      note,
      ...statusChangeArgs(input.status, nowIso(ctx)),
      input.status,
      input.reportPath ?? null,
      blockedOn,
      nowIso(ctx),
      input.status,
      input.status,
      current.id,
    );
  recordSteps(ctx.db, current.id, nowIso(ctx));
  markActive(ctx, session);
  return agentById(ctx, current.id);
}

export function finishAgent(
  ctx: Ctx,
  session: string,
  name: string,
  input: FinishAgentInput,
): Agent {
  const agent = requireAgent(ctx, session, name);
  const nothingToApply = input.nothingToApply === true;
  const status = input.blockedCause
    ? 'blocked'
    : statusWhenDone(
        { ...agent, produced: input.produced ?? agent.produced, nothingToApply },
        input.hasQuestions,
      );
  const at = nowIso(ctx);
  // A paired fork, or an agent a server runs, keeps writing its final message after agent_done; the
  // end of its turn marks the real end.
  ctx.db
    .prepare(
      `UPDATE agents SET pending_status = ?, note = ?, report_path = ?, done_at = ?, updated_at = ?,
         produced = COALESCE(?, produced), recommended_then = COALESCE(?, recommended_then),
         blocked_cause = ?, nothing_to_apply = ?
       WHERE id = ?`,
    )
    .run(
      status,
      REPORTING_NOTE,
      input.reportPath,
      at,
      at,
      toJsonColumn(producedSchema, input.produced, 'produced'),
      toJsonColumn(recommendedThenSchema, input.recommendedThen, 'recommended_then'),
      input.blockedCause ?? null,
      nothingToApply ? 1 : 0,
      agent.id,
    );
  clearAgentStop(ctx, agent.id);
  if (!agent.harnessAgentId && !agent.harnessRef) publishPending(ctx, agent.id);
  return agentById(ctx, agent.id);
}

export function closeAgent(
  ctx: Ctx,
  session: string,
  name: string,
  event: Omit<LogEventInput, 'agent' | 'agentId'>,
): Agent {
  const agent = requireAgent(ctx, session, name);
  ctx.db
    .prepare(`UPDATE agents SET ${CLOSE_SET} WHERE id = ?`)
    .run(nowIso(ctx), nowIso(ctx), agent.id);
  recordSteps(ctx.db, agent.id, nowIso(ctx));
  if (agent.role === 'orchestrator' && agent.job !== null) {
    restoreUnread(ctx.db, session, agent.job);
  }
  logEvent(ctx, session, { ...event, agent: agent.name, agentId: agent.id });
  return agentById(ctx, agent.id);
}

export function dropAgent(ctx: Ctx, session: string, name: string, reason?: string): Agent {
  return closeAgent(ctx, session, name, { type: 'dropped', note: reason });
}

/** What an agent put in place of another keeps of it. */
export interface Takeover {
  from: string;
  // The limit it was put in place for.
  limit: number;
  // The saved conversation of the one it replaces.
  transcript?: string | undefined;
  // Its work was handed in: only what was asked since is left to do.
  handedIn?: boolean | undefined;
  // It was cut on something it had already read, which only its conversation holds.
  cut?: boolean | undefined;
}

export interface ReplaceAgentInput {
  name: string;
  harness: string;
  model: string | null;
  takeover: Omit<Takeover, 'from'>;
}

// Every place that means an open agent by its name: a new one is added here. What tells the past
// (events, reply lines, closed agents) keeps the name it had.
const NAME_COLUMNS = ['target', 'blocked_on', 'later_after'] as const;

function renameReferences(
  ctx: Ctx,
  session: string,
  name: string,
  next: string,
  since: string,
): void {
  for (const column of NAME_COLUMNS) {
    ctx.db
      .prepare(
        `UPDATE agents SET ${column} = ?
         WHERE session = ? AND ${column} = ? AND status != 'closed'`,
      )
      .run(next, session, name);
  }
  // Its thread lines: an earlier agent of that name keeps its own.
  ctx.db
    .prepare('UPDATE agent_lines SET agent = ? WHERE session = ? AND agent = ? AND at >= ?')
    .run(next, session, name, since);
  renameInProposals(ctx, session, name, next);
}

// The launches still waiting name it as their target or in what they attach.
function renameInProposals(ctx: Ctx, session: string, name: string, next: string): void {
  const rows = ctx.db
    .prepare(
      `SELECT id, request, fields FROM launch_proposals
       WHERE session = ? AND status IN ('requested', 'ready')`,
    )
    .all(session) as unknown as { id: number; request: string; fields: string | null }[];
  const renamed = (column: string | null) =>
    column &&
    JSON.stringify(JSON.parse(column), (key, value: unknown) =>
      ['target', 'agent', 'review'].includes(key) && value === name ? next : value,
    );
  for (const { id, request, fields } of rows) {
    ctx.db
      .prepare('UPDATE launch_proposals SET request = ?, fields = ? WHERE id = ?')
      .run(renamed(request), renamed(fields), id);
  }
}

/**
 * Goes on as another agent on the same row, so that all it holds stays its own. What it was is kept
 * beside as a closed agent under its former name.
 */
export function replaceAgent(
  ctx: Ctx,
  session: string,
  name: string,
  { name: next, harness, model, takeover }: ReplaceAgentInput,
): { agent: Agent; former: Agent } {
  const { id, startedAt } = requireAgent(ctx, session, name);
  const at = nowIso(ctx);
  ctx.db.prepare('UPDATE agents SET name = ? WHERE id = ?').run(next, id);
  renameReferences(ctx, session, name, next, startedAt);
  const formerId = Number(
    ctx.db
      .prepare(
        `INSERT INTO agents (session, name, role, task, status, kind, kind_def, job, level, mission,
           harness, model, effort, context, harness_ref, report_path, started_at, updated_at,
           status_since, done_at)
         SELECT session, ?, role, task, 'closed', kind, kind_def, job, level, mission, harness,
           model, effort, context, harness_ref, report_path, started_at, ?, ?, ?
         FROM agents WHERE id = ?`,
      )
      .run(name, at, at, at, id).lastInsertRowid,
  );
  ctx.db
    .prepare(
      `UPDATE agents SET harness = ?, model = ?, context = 'cold', harness_ref = NULL,
         harness_agent_id = NULL, updated_at = ? WHERE id = ?`,
    )
    .run(harness, model, at, id);
  // Its own conversation starts from nothing: it was never launched and has read no spec.
  ctx.db
    .prepare("UPDATE events SET agent_id = ? WHERE agent_id = ? AND type = 'launched'")
    .run(formerId, id);
  ctx.db.prepare('UPDATE spec_reads SET agent_id = ? WHERE agent_id = ?').run(formerId, id);
  restartDiscussionTurns(ctx, id);
  logEvent(ctx, session, {
    type: 'dropped',
    agent: name,
    agentId: formerId,
    note: `replaced by ${next} on ${model ?? harness}`,
    payload: { successor: id, takeover: { ...takeover, from: name } },
  });
  return { agent: agentById(ctx, id), former: agentById(ctx, formerId) };
}

export function takeoverOf(ctx: Ctx, agentId: number): Takeover | undefined {
  const row = ctx.db
    .prepare(
      `SELECT json_extract(payload, '$.takeover') AS takeover FROM events
       WHERE type = 'dropped' AND json_extract(payload, '$.successor') = ?
       ORDER BY id DESC LIMIT 1`,
    )
    .get(agentId) as { takeover: string } | undefined;
  return row && (JSON.parse(row.takeover) as Takeover);
}

export const PROMOTE_KIND_REQUIRED = 'kind is required: a kind its then lists as promote <kind>';

/** The kinds an agent may be promoted to: the promote steps of its then. */
export function promotionsOf(agent: Agent, kinds: KindCatalog): string[] {
  return thenOf(agent, kinds)
    .map(parseThen)
    .filter((step) => step?.primitive === 'promote')
    .map((step) => step!.kind!);
}

export interface PromoteAgentInput {
  level?: Level | undefined;
  kind: string | undefined;
  isolatedSpace?: string | undefined;
  // Merged into what the agent keeps, or replacing it when its isolated space changes.
  providerData?: ProviderData | undefined;
  // The target kind resolved; the previous snapshot goes to the promoted event.
  kindDef?: Snapshot | undefined;
  // cold and fork only route the promotion; a given mission replaces a cold agent's.
  cold?: boolean | undefined;
  fork?: boolean | undefined;
  mission?: string | undefined;
  brief?: LaunchBrief | undefined;
  target?: string | undefined;
  wholeJob?: boolean | undefined;
  kinds?: KindCatalog | undefined;
  // The agent has a conversation to be told of its new kind in.
  untold?: boolean | undefined;
  // Thrown as ISOLATION_REQUIRED when the agent would work in an isolated space it doesn't have.
  isolationRequired?: string | undefined;
}

/** The checked target kind of a promotion, whether the same agent continues or a new one starts. */
export function checkPromotion(
  ctx: Ctx,
  session: string,
  name: string,
  input: PromoteAgentInput,
): { agent: Agent; target: string; targetDef: KindDefinition } {
  const agent = requireAgent(ctx, session, name);
  const target = input.kind;
  if (!target) throw new RucherError('INVALID_KIND', PROMOTE_KIND_REQUIRED);
  if (!input.kindDef) throw new RucherError('INVALID_KIND', `${name} has no kind definition`);
  if (!input.kinds) throw new RucherError('INVALID_KIND', `${name} has no kind registry`);
  const allowed = promotionsOf(agent, input.kinds);
  if (!allowed.includes(target)) {
    throw new RucherError(
      'INVALID_KIND',
      allowed.length === 0
        ? `A ${kindWord(agent)} agent is never promoted: its then has no promote`
        : `${name} is ${kindWord(agent)}: it is promoted to ${allowed.join(' or ')}, not ${target}`,
    );
  }
  const targetDef = kindDefOf({ name, kindDef: input.kindDef });
  if (input.isolatedSpace && !targetDef.access.includes('isolated')) {
    throw new RucherError(
      'INVALID_KIND',
      `A ${target} agent is read-only and takes no isolated space: promote ${name} without one`,
    );
  }
  const supplied = input.target?.trim() || null;
  if (supplied === name) {
    throw new RucherError(
      'INVALID_TARGET',
      `Target "${name}" is the agent being promoted; name another, or main[:<range>]`,
    );
  }
  return { agent, target, targetDef };
}

/** The first free name derived from an agent's own: sso, sso-2, sso-3. */
export function successorName(
  ctx: Ctx,
  session: string,
  name: string,
  kinds?: KindCatalog,
): string {
  const base = name.replace(/-\d+$/, '');
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${n}`;
    const taken = ctx.db
      .prepare('SELECT 1 FROM agents WHERE session = ? AND name = ?')
      .get(session, candidate);
    if (!taken && !(kinds && kindWordIn(candidate, kinds))) return candidate;
  }
}

/** The preset an agent was launched with, from its first journal entry. */
export function presetOf(ctx: Ctx, agentId: number): Snapshot | undefined {
  const row = ctx.db
    .prepare(
      "SELECT payload FROM events WHERE agent_id = ? AND type = 'started' ORDER BY id LIMIT 1",
    )
    .get(agentId) as { payload: string | null } | undefined;
  const payload = fromJsonColumn(snapshot, row?.payload ?? null);
  return snapshot.safeParse(payload?.preset).data;
}

// What an agent keeps of a brief: a plan step's documents too, when it takes over from one.
export interface StoredBrief extends LaunchBrief {
  refs?: string[] | undefined;
}

export interface KeptBrief extends StoredBrief {
  // Said of a goal that a promotion kept as the former one.
  formerDone?: string | undefined;
}

const storedBrief = LaunchBriefSchema.extend({ refs: z.array(z.string()).optional() });

/** Whether the agent was promoted while it held this plan step. */
export function promotedOnStep(ctx: Ctx, agentId: number, job: number, step: string): boolean {
  return !!ctx.db
    .prepare(
      `SELECT 1 FROM events WHERE agent_id = ? AND type = 'promoted'
         AND json_extract(payload, '$.step.job') = ? AND json_extract(payload, '$.step.id') = ?`,
    )
    .get(agentId, job, step);
}

/**
 * The brief an agent was launched with, as its promotions changed it; with `step`, only what the
 * promotions made on that plan step said.
 */
export function launchBriefOf(
  ctx: Ctx,
  agentId: number,
  step?: { job: number; id: string },
): KeptBrief {
  const rows = ctx.db
    .prepare(
      "SELECT type, payload FROM events WHERE agent_id = ? AND type IN ('started', 'promoted') ORDER BY id",
    )
    .all(agentId) as { type: string; payload: string | null }[];
  let kept: KeptBrief = {};
  for (const row of rows) {
    const payload = fromJsonColumn(snapshot, row.payload);
    if (step) {
      const on = payload?.step as { job?: unknown; id?: unknown } | undefined;
      if (row.type === 'started' || on?.job !== step.job || on.id !== step.id) continue;
    }
    const given: StoredBrief = storedBrief.safeParse(payload?.brief ?? {}).data ?? {};
    if (row.type === 'started') {
      kept = given;
      continue;
    }
    // A reason and a budget outlast a promotion; how one sees it done belongs to its goal.
    kept = {
      why: given.why ?? kept.why,
      refs: kept.refs,
      budget: given.budget ?? kept.budget,
      done: given.done,
      formerDone: payload?.mission_kept === true ? (kept.done ?? kept.formerDone) : undefined,
    };
  }
  return kept;
}

/** The agent a new one replaced, from its first journal entry. */
export function originOf(ctx: Ctx, agentId: number): AgentOrigin | undefined {
  const row = ctx.db
    .prepare(
      "SELECT payload FROM events WHERE agent_id = ? AND type = 'started' ORDER BY id LIMIT 1",
    )
    .get(agentId) as { payload: string | null } | undefined;
  const origin = (row?.payload ? (JSON.parse(row.payload) as { origin?: unknown }) : {}).origin as
    | Partial<AgentOrigin>
    | undefined;
  return typeof origin?.kind === 'string' && typeof origin.agent === 'string'
    ? { kind: origin.kind, agent: origin.agent }
    : undefined;
}

export function promoteAgent(
  ctx: Ctx,
  session: string,
  name: string,
  input: PromoteAgentInput,
): Agent {
  const { agent, target, targetDef } = checkPromotion(ctx, session, name, input);
  const nextTarget = targetFor(
    ctx,
    session,
    target,
    targetDef,
    input.target,
    false,
    input.wholeJob,
  );
  const data = toJsonColumn(providerData, input.providerData, 'provider_data');
  const held = stepOfAgent(ctx, agent.id);
  // The deliverable and the next move belonged to the previous contract.
  ctx.db
    .prepare(
      `UPDATE agents SET kind = ?, target = ?, promoted_from = ?, status = 'running',
         pending_status = NULL, note = NULL, blocked_on = NULL, isolated_space = COALESCE(?, isolated_space),
         provider_data = CASE WHEN ? != isolated_space THEN ?
           ELSE COALESCE(json_patch(COALESCE(provider_data, '{}'), ?), provider_data) END, mission = COALESCE(?, mission), queue_order = NULL, later = NULL,
         later_after = NULL, status_since = ?, updated_at = ?,
         kind_def = ?, level = ?, ${CLEAR_WAIT_SET}, produced = NULL, recommended_then = NULL, nothing_to_apply = 0
       WHERE id = ?`,
    )
    .run(
      target,
      nextTarget,
      agent.kind,
      input.isolatedSpace ?? null,
      input.isolatedSpace ?? null,
      data,
      data,
      agent.context === 'cold' ? input.mission?.trim() || null : null,
      nowIso(ctx),
      nowIso(ctx),
      toJsonColumn(snapshot, input.kindDef, 'kind_def'),
      input.level ?? keptLevel(agent, targetDef.access, targetDef.level) ?? null,
      agent.id,
    );
  moveSteps(ctx.db, agent.id, agent.id, target, nowIso(ctx));
  recordSteps(ctx.db, agent.id, nowIso(ctx));
  clearAgentStop(ctx, agent.id);
  logEvent(ctx, session, {
    type: 'promoted',
    agent: agent.name,
    agentId: agent.id,
    note: `${agent.kind} to ${target}`,
    payload: {
      from: agent.kind,
      to: target,
      kind_def: agent.kindDef,
      produced: agent.produced,
      recommended_then: agent.recommendedThen,
      former_target: agent.target ?? undefined,
      mission_kept: (agent.context === 'cold' && !input.mission?.trim()) || undefined,
      brief: input.brief,
      step: held && { job: held.job, id: held.step.id },
      untold: input.untold || undefined,
    },
  });
  return agentById(ctx, agent.id);
}

export interface Promotion {
  // What it targeted before, which its new kind may not keep.
  formerTarget: string | undefined;
  // The mission is still the former kind's.
  missionKept: boolean;
  // The former kind handed in a plan.
  fromPlan: boolean;
  untold: boolean;
}

// From the contract and declaration a promotion kept of the former kind.
function handedPlan(payload: Record<string, unknown> | null | undefined): boolean {
  const { kind_def: kindDef, produced } = payload ?? {};
  if (!kindDef) return false;
  return deliverablesOf({ kindDef, produced: produced ?? null } as EndAgent).includes('plan');
}

/** The last promotion an agent went on from. */
export function promotionOf(ctx: Ctx, id: number): Promotion | undefined {
  const rows = ctx.db
    .prepare(
      `SELECT type, payload FROM events WHERE agent_id = ? AND type IN ('promoted', 'told')
       AND json_extract(payload, '$.verify') IS NULL ORDER BY id`,
    )
    .all(id) as { type: string; payload: string | null }[];
  const at = rows.findLastIndex((row) => row.type === 'promoted');
  if (at < 0) return undefined;
  const payload = fromJsonColumn(snapshot, rows[at]!.payload);
  return {
    formerTarget: typeof payload?.former_target === 'string' ? payload.former_target : undefined,
    missionKept: payload?.mission_kept === true,
    fromPlan: handedPlan(payload),
    untold: payload?.untold === true && at === rows.length - 1,
  };
}

/** The verifies whose findings, sent to the agent, have yet to reach its conversation. */
export function untoldRounds(ctx: Ctx, id: number): number[] {
  const rows = ctx.db
    .prepare(
      `SELECT type, json_extract(payload, '$.verify') AS verify FROM events
       WHERE agent_id = ? AND type IN ('round_sent', 'told') ORDER BY id`,
    )
    .all(id) as { type: string; verify: number | null }[];
  const unread = new Set<number>();
  for (const { type, verify } of rows) {
    if (type === 'round_sent') unread.add(verify!);
    else if (verify === null) unread.clear();
    else unread.delete(verify);
  }
  return [...unread];
}

/** Who decided each finding whose agent is still to be launched, by finding number. */
export function heldSpawns<Decider>(ctx: Ctx, id: number): Map<number, Decider> {
  const rows = ctx.db
    .prepare(
      `SELECT type, payload FROM events
       WHERE agent_id = ? AND type IN ('spawn_held', 'spawn_released') ORDER BY id`,
    )
    .all(id) as { type: string; payload: string | null }[];
  const held = new Map<number, Decider>();
  for (const { type, payload } of rows) {
    if (type === 'spawn_released') held.clear();
    else {
      const { findings, by } = JSON.parse(payload!) as { findings: number[]; by: Decider };
      for (const n of findings) held.set(n, by);
    }
  }
  return held;
}

export interface KindStep {
  kind: string;
  kindDef: Snapshot | null;
  at: string | null;
}

// Every kind the agent held, oldest first, each with the contract it ran under.
export function kindHistory(ctx: Ctx, id: number): KindStep[] {
  if (getAgentById(ctx, id)?.role === 'orchestrator') return [];
  const agent = agentById(ctx, id);
  const rows = ctx.db
    .prepare("SELECT at, payload FROM events WHERE agent_id = ? AND type = 'promoted' ORDER BY id")
    .all(id) as { at: string; payload: string | null }[];
  const steps: KindStep[] = [];
  let since: string | null = agent.startedAt;
  for (const row of rows) {
    const payload = fromJsonColumn(snapshot, row.payload);
    // Replaced by a new agent, it closed: its kind never changed.
    if (payload?.successor) continue;
    const kind = typeof payload?.from === 'string' ? payload.from : (agent.promotedFrom ?? '');
    const kindDef = snapshot.safeParse(payload?.kind_def);
    steps.push({ kind, kindDef: kindDef.success ? kindDef.data : null, at: since });
    since = row.at;
  }
  steps.push({ kind: kindWord(agent), kindDef: agent.kindDef, at: since });
  return steps;
}

export function listAgents(ctx: Ctx, session: string, options: ListAgentsOptions = {}): Agent[] {
  const where = options.includeClosed ? '' : "AND status != 'closed'";
  const rows = ctx.db
    .prepare(
      `SELECT ${AGENT_COLUMNS} FROM agents WHERE session = ? ${where} ORDER BY started_at ASC, name ASC`,
    )
    .all(session) as unknown as unknown as AgentRow[];
  return rows.map(toAgent);
}

/** In every workspace: the agents marked at work, stopped or not. */
export function listAgentsAtWork(ctx: Ctx): Agent[] {
  const rows = ctx.db
    .prepare(
      `SELECT ${AGENT_COLUMNS} FROM agents WHERE status = 'running' AND pending_status IS NULL
       ORDER BY started_at ASC, id ASC`,
    )
    .all() as unknown as AgentRow[];
  return rows.map(toAgent);
}

/** In every workspace: the agents not closed, each with its session's workspace. */
export function listOpenAgents(ctx: Ctx): { agent: Agent; workspace: string | null }[] {
  const rows = ctx.db
    .prepare(
      `SELECT ${AGENT_COLUMNS},
         (SELECT workspace FROM sessions WHERE sessions.id = agents.session) AS session_workspace
       FROM agents WHERE status != 'closed' ORDER BY started_at ASC, id ASC`,
    )
    .all() as unknown as (AgentRow & { session_workspace: string | null })[];
  return rows.map((row) => ({ agent: toAgent(row), workspace: row.session_workspace }));
}

export interface IsolatedAgent {
  session: string;
  name: string;
  open: boolean;
  isolatedSpace: string;
  committed: boolean;
  // Delivered on its own branch: the branch is the only copy of its commit until a PR holds it.
  own: boolean;
  pr: boolean;
}

// Whether any agent was recorded with a folder or report under `folder`.
export function agentRecordedUnder(ctx: Ctx, folder: string): boolean {
  const prefix = `${folder}/`;
  const columns = ['isolated_space', 'sandbox', 'report_path'];
  const row = ctx.db
    .prepare(
      `SELECT 1 FROM agents WHERE ${columns.map((column) => `substr(${column}, 1, ?) = ?`).join(' OR ')} LIMIT 1`,
    )
    .get(...columns.flatMap(() => [prefix.length, prefix]));
  return row !== undefined;
}

export function isolatedAgents(ctx: Ctx): IsolatedAgent[] {
  const rows = ctx.db
    .prepare(
      `SELECT session, name, status != 'closed' AS open, isolated_space AS isolatedSpace,
         EXISTS (SELECT 1 FROM events WHERE agent_id = agents.id AND type = 'committed') AS committed,
         COALESCE(json_extract(kind_def, '$.deliver.target') = 'own', 0) AS own,
         EXISTS (SELECT 1 FROM events WHERE agent_id = agents.id AND type = 'pr') AS pr
       FROM agents WHERE isolated_space IS NOT NULL ORDER BY id`,
    )
    .all() as unknown as {
    session: string;
    name: string;
    open: number;
    isolatedSpace: string;
    committed: number;
    own: number;
    pr: number;
  }[];
  return rows.map((row) => ({
    ...row,
    open: row.open === 1,
    committed: row.committed === 1,
    own: row.own === 1,
    pr: row.pr === 1,
  }));
}

/**
 * Puts a waiting agent off: to the end of the queue, or until `after` has handed in or closed. Its
 * pin ends: the latest gesture wins.
 */
export function setAgentLater(
  ctx: Ctx,
  id: number,
  later: 'plain' | 'after',
  after: string | null,
): Agent {
  ctx.db
    .prepare(
      'UPDATE agents SET later = ?, later_after = ?, queue_order = NULL, updated_at = ? WHERE id = ?',
    )
    .run(later, after, nowIso(ctx), id);
  return agentById(ctx, id);
}

export function reorderQueue(ctx: Ctx, session: string, names: string[]): Agent[] {
  const at = nowIso(ctx);
  ctx.db.prepare('UPDATE agents SET queue_order = NULL WHERE session = ?').run(session);
  const update = ctx.db.prepare(
    "UPDATE agents SET queue_order = ?, updated_at = ? WHERE session = ? AND name = ? AND status != 'closed'",
  );
  names.forEach((name, index) => {
    update.run(index + 1, at, session, sanitizeNote(name));
  });
  return listAgents(ctx, session);
}
