import { dismissOpenLaunchProposals } from './launch-proposals.ts';
import { moveSessionSpecsToDetached } from './specs.ts';
import { transaction } from './db/transaction.ts';
import type { DatabaseSync } from 'node:sqlite';
import { type InterfaceId, type Mode, modeOf, RucherError } from '@rucher/protocol';
import { fromJsonColumn, type Snapshot, snapshot } from './agent-json.ts';
import { closeAgentsWhere } from './agents.ts';
import { skipStepsWhere } from './step-records.ts';
import { type Ctx, nowIso } from './context.ts';
import { logEvent } from './events.ts';
import {
  type ActivityOverlay,
  type AgeThresholds,
  type ChosenAge,
  sessionActivity,
  sessionState,
} from './session-status.ts';
import { type Workspace, repoNameFor } from './workspace/model.ts';
import { type ObservedRun, observedColumns } from './observed-run.ts';
import { DEFAULT_HARNESS, DEFAULT_INTERFACE } from '@rucher/protocol';

export type SessionKind = 'active' | 'temp';
// Whether the harness process is alive; the session's status for a person is computed in session-status.ts.
export type SessionStatus = 'running' | 'idle';

// The process driving a session: the server, or one interactive harness process, told apart from a
// recycled pid by its start time.
export type AttachedTo =
  | { kind: 'server' }
  | { kind: 'interactive'; pid: number; pidStart: string; at: string };

export interface Session {
  id: string;
  workspace: string;
  name: string | null;
  purpose: string | null;
  kind: SessionKind;
  status: SessionStatus;
  cwd: string | null;
  repo: string | null;
  interface: string;
  mode: Mode;
  attachedTo: AttachedTo | null;
  harnessPid: number | null;
  hookedAt: string | null;
  lastTitle: string | null;
  parentId: string | null;
  promptVersion: string | null;
  createdAt: string;
  lastActiveAt: string;
  endedAt: string | null;
  archivedAt: string | null;
  chosenAge: ChosenAge | null;
  chosenAgeAt: string | null;
  pinnedAt: string | null;
  unpinnedAt: string | null;
  // The main agent's harness, model and effort; harnessRef is its id there when it differs from id.
  harness: string | null;
  model: string | null;
  effort: string | null;
  harnessRef: string | null;
  profile: string | null;
  // The resolved profile and where each setting came from, frozen for the session.
  profileDef: Snapshot | null;
}

interface SessionRow {
  id: string;
  workspace: string;
  name: string | null;
  purpose: string | null;
  kind: SessionKind;
  status: SessionStatus;
  cwd: string | null;
  repo: string | null;
  interface: string;
  mode: Mode;
  attached_to: string | null;
  harness_pid: number | null;
  hooked_at: string | null;
  last_title: string | null;
  parent_id: string | null;
  prompt_version: string | null;
  created_at: string;
  last_active_at: string;
  ended_at: string | null;
  archived_at: string | null;
  chosen_age: ChosenAge | null;
  chosen_age_at: string | null;
  pinned_at: string | null;
  unpinned_at: string | null;
  harness: string | null;
  model: string | null;
  effort: string | null;
  harness_ref: string | null;
  profile: string | null;
  profile_def: string | null;
}

export interface HarnessSessionPayload {
  session_id: string;
  cwd?: string | undefined;
  source?: string | undefined;
  session_title?: string | undefined;
  model?: string | undefined;
  // Set when the hook fires inside a subagent; session_id and transcript_path stay the main's.
  agent_id?: string | undefined;
  agent_type?: string | undefined;
  transcript_path?: string | undefined;
}

export type HookSessionPayload = HarnessSessionPayload;

export interface HookEnv {
  interface?: string | undefined;
  processId?: number | null | undefined;
  RUCHER_PURGE_DAYS?: string | undefined;
  RUCHER_HOME?: string | undefined;
  RUCHER_SESSION_ID?: string | undefined;
  RUCHER_PROMPT_VERSION?: string | undefined;
  // The harness's variables that say where it keeps its conversations.
  harnessEnv?: Record<string, string | undefined> | undefined;
}

export interface CreateSessionInput {
  id: string;
  kind: SessionKind;
  name?: string | null | undefined;
  cwd: string;
  repo?: string | null | undefined;
  interface?: string | undefined;
  parentId?: string | null | undefined;
  promptVersion?: string | null | undefined;
  // For an interface that is not its own harness.
  harness?: string | null | undefined;
  model?: string | null | undefined;
  effort?: string | null | undefined;
}

export interface ListSessionsOptions {
  includeTemp?: boolean | undefined;
  includeArchived?: boolean | undefined;
}

const COLUMNS = `id, workspace, name, purpose, kind, status, cwd, repo, interface, mode, attached_to, harness_pid,
  hooked_at, last_title, parent_id, prompt_version, created_at, last_active_at, ended_at, archived_at, harness, model,
  effort, harness_ref, profile, profile_def, chosen_age, chosen_age_at,
  pinned_at, unpinned_at`;

// The claude-code interface is its own harness; the others set their harness themselves.
function interfaceHarness(id: string): string | null {
  return id === DEFAULT_INTERFACE ? DEFAULT_HARNESS : null;
}

function toSession(row: SessionRow): Session {
  return {
    id: row.id,
    workspace: row.workspace,
    name: row.name,
    purpose: row.purpose,
    kind: row.kind,
    status: row.status,
    cwd: row.cwd,
    repo: row.repo,
    interface: row.interface,
    mode: row.mode,
    attachedTo: row.attached_to === null ? null : (JSON.parse(row.attached_to) as AttachedTo),
    harnessPid: row.harness_pid,
    hookedAt: row.hooked_at,
    lastTitle: row.last_title,
    parentId: row.parent_id,
    promptVersion: row.prompt_version,
    createdAt: row.created_at,
    lastActiveAt: row.last_active_at,
    endedAt: row.ended_at,
    archivedAt: row.archived_at,
    chosenAge: row.chosen_age,
    chosenAgeAt: row.chosen_age_at,
    pinnedAt: row.pinned_at,
    unpinnedAt: row.unpinned_at,
    harness: row.harness,
    model: row.model,
    effort: row.effort,
    harnessRef: row.harness_ref,
    profile: row.profile,
    profileDef: fromJsonColumn(snapshot, row.profile_def),
  };
}

function workspaceOf(ctx: Ctx): string {
  if (ctx.workspace !== null) return ctx.workspace;
  throw new RucherError('NO_WORKSPACE', 'A session belongs to a workspace: there is none here');
}

export function getSession(ctx: Ctx, id: string): Session | undefined {
  const row = ctx.db.prepare(`SELECT ${COLUMNS} FROM sessions WHERE id = ?`).get(id) as
    | SessionRow
    | undefined;
  return row && toSession(row);
}

export function requireSession(ctx: Ctx, id: string): Session {
  const session = getSession(ctx, id);
  if (!session) throw new RucherError('SESSION_NOT_FOUND', `Unknown session ${id}`);
  return session;
}

export function ensureSession(
  ctx: Ctx,
  id: string,
  cwd?: string,
  workspace?: Workspace | null,
): Session {
  const existing = getSession(ctx, id);
  if (existing) return existing;
  const at = nowIso(ctx);
  ctx.db
    .prepare(
      `INSERT INTO sessions (id, workspace, cwd, repo, harness, created_at, last_active_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      workspaceOf(ctx),
      cwd ?? null,
      workspace ? repoNameFor(workspace, cwd) : null,
      interfaceHarness(DEFAULT_INTERFACE),
      at,
      at,
    );
  return requireSession(ctx, id);
}

function nameTaken(error: unknown, name: string | null | undefined): never {
  if (name && error instanceof Error && error.message.includes('UNIQUE')) {
    throw new RucherError('SESSION_NAME_TAKEN', `A session named "${name}" already exists`);
  }
  throw error;
}

export function createSession(ctx: Ctx, input: CreateSessionInput): Session {
  if (input.kind === 'active' && !input.name) {
    throw new RucherError('SESSION_NAME_REQUIRED', 'An active session needs a name');
  }
  const at = nowIso(ctx);
  try {
    ctx.db
      .prepare(
        `INSERT INTO sessions (id, workspace, name, kind, status, cwd, repo, interface, mode, harness,
           model, effort, last_title, parent_id, prompt_version, created_at, last_active_at)
         VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        workspaceOf(ctx),
        input.name ?? null,
        input.kind,
        input.cwd,
        input.repo ?? null,
        input.interface ?? DEFAULT_INTERFACE,
        modeOf((input.interface ?? DEFAULT_INTERFACE) as InterfaceId),
        input.harness ?? interfaceHarness(input.interface ?? DEFAULT_INTERFACE),
        input.model ?? null,
        input.effort ?? null,
        input.name ?? null,
        input.parentId ?? null,
        input.promptVersion ?? null,
        at,
        at,
      );
  } catch (error) {
    nameTaken(error, input.name);
  }
  return requireSession(ctx, input.id);
}

export function setSessionKind(
  ctx: Ctx,
  id: string,
  kind: SessionKind,
  name?: string | null,
): Session {
  const session = requireSession(ctx, id);
  const nextName = name ?? session.name;
  if (kind === 'active' && !nextName) {
    throw new RucherError('SESSION_NAME_REQUIRED', 'An active session needs a name');
  }
  try {
    ctx.db
      .prepare('UPDATE sessions SET kind = ?, name = ?, last_title = ? WHERE id = ?')
      .run(kind, nextName, nextName ?? session.lastTitle, id);
  } catch (error) {
    nameTaken(error, nextName);
  }
  return requireSession(ctx, id);
}

// Both the launching process and the SessionEnd hook report the end: only the first one counts.
export function endSession(ctx: Ctx, id: string): Session {
  const session = requireSession(ctx, id);
  if (session.status !== 'running') return session;
  const ended = setSessionStatus(ctx, id, 'idle');
  logEvent(ctx, id, { type: 'session.ended' });
  return ended;
}

// A server letting go of a session is no work of it: it keeps the age it had.
export function releaseSession(ctx: Ctx, id: string): Session {
  const { lastActiveAt } = requireSession(ctx, id);
  endSession(ctx, id);
  ctx.db.prepare('UPDATE sessions SET last_active_at = ? WHERE id = ?').run(lastActiveAt, id);
  return requireSession(ctx, id);
}

function titleAvailable(ctx: Ctx, id: string, title: string): boolean {
  const owner = sessionByName(ctx, title);
  return !owner || owner.id === id;
}

// The Rucher name is canonical: a harness title only renames the session when the title itself
// changed since it was last seen, so a rename made in Rucher survives the next prompt.
export function adoptTitle(ctx: Ctx, id: string, rawTitle: string | undefined): Session {
  const session = requireSession(ctx, id);
  const title = rawTitle?.trim() || null;
  if (title === null || title === session.lastTitle) return session;
  ctx.db.prepare('UPDATE sessions SET last_title = ? WHERE id = ?').run(title, id);
  if (title === session.name || !titleAvailable(ctx, id, title)) return requireSession(ctx, id);
  ctx.db
    .prepare(
      `UPDATE sessions
       SET name = ?, kind = CASE WHEN name IS NULL THEN 'active' ELSE kind END
       WHERE id = ?`,
    )
    .run(title, id);
  return requireSession(ctx, id);
}

export function upsertFromHook(
  ctx: Ctx,
  workspace: Workspace | null,
  payload: HookSessionPayload,
  env: HookEnv = {},
): Session {
  const at = nowIso(ctx);
  const id = env.interface ?? DEFAULT_INTERFACE;
  const harnessPid = env.processId ?? null;
  const repo = workspace ? repoNameFor(workspace, payload.cwd) : null;
  const existing = getSession(ctx, payload.session_id);
  if (!existing) {
    ctx.db
      .prepare(
        `INSERT INTO sessions (id, workspace, cwd, repo, interface, mode, harness, harness_pid,
           hooked_at, created_at, last_active_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        payload.session_id,
        workspaceOf(ctx),
        payload.cwd ?? null,
        repo,
        id,
        modeOf(id as InterfaceId),
        interfaceHarness(id),
        harnessPid,
        at,
        at,
        at,
      );
  } else {
    ctx.db
      .prepare(
        `UPDATE sessions
         SET last_active_at = ?, hooked_at = ?, cwd = ?, repo = ?, interface = ?, harness_pid = ?
         WHERE id = ?`,
      )
      .run(
        at,
        at,
        // The harness keeps transcripts under the launch cwd; the hook's cwd follows every `cd`.
        existing.cwd ?? payload.cwd ?? null,
        existing.cwd ? existing.repo : (repo ?? existing.repo),
        id,
        harnessPid ?? existing.harnessPid,
        payload.session_id,
      );
  }
  return adoptTitle(ctx, payload.session_id, payload.session_title);
}

export function touchSession(ctx: Ctx, id: string): void {
  ctx.db.prepare('UPDATE sessions SET last_active_at = ? WHERE id = ?').run(nowIso(ctx), id);
}

export function nameSession(ctx: Ctx, id: string, name: string, purpose?: string): Session {
  requireSession(ctx, id);
  try {
    ctx.db
      .prepare(
        `UPDATE sessions
         SET name = ?, purpose = COALESCE(?, purpose), last_active_at = ?,
             kind = 'active'
         WHERE id = ?`,
      )
      .run(name, purpose ?? null, nowIso(ctx), id);
  } catch (error) {
    if (error instanceof Error && error.message.includes('UNIQUE')) {
      throw new RucherError('SESSION_NAME_TAKEN', `A session named "${name}" already exists`);
    }
    throw error;
  }
  return requireSession(ctx, id);
}

export function listSessions(ctx: Ctx, options: ListSessionsOptions = {}): Session[] {
  const conditions: string[] = ['workspace = ?'];
  if (!options.includeTemp) conditions.push("kind != 'temp'");
  if (!options.includeArchived) conditions.push('archived_at IS NULL');
  const rows = ctx.db
    .prepare(
      `SELECT ${COLUMNS} FROM sessions WHERE ${conditions.join(' AND ')} ORDER BY last_active_at DESC, rowid DESC`,
    )
    .all(ctx.workspace) as unknown as SessionRow[];
  return rows.map(toSession);
}

// No activity and no event: the choice is no work of the session.
function chooseAge(
  ctx: Ctx,
  id: string,
  age: ChosenAge,
  thresholds: AgeThresholds,
  overlay: ActivityOverlay,
): Session {
  const session = requireSession(ctx, id);
  const label = session.name ?? shortId(session.id);
  const [from, action, done] =
    age === 'past' ? ['recent', 'mark it done', 'marked done'] : ['past', 'hide it', 'hidden'];
  const state = sessionState(ctx, session, thresholds, overlay);
  if (state.age === 'archived') {
    throw new RucherError('SESSION_ARCHIVED', `Session ${label} is archived`);
  }
  if (state.activity !== 'idle') {
    throw new RucherError('SESSION_NOT_IDLE', `Session ${label} is not idle: ${action} once it is`);
  }
  if (state.age !== from) {
    throw new RucherError(
      'SESSION_AGE_INVALID',
      `Session ${label} is ${state.age}: only a ${from} session can be ${done}`,
    );
  }
  const at = nowIso(ctx);
  ctx.db
    .prepare('UPDATE sessions SET chosen_age = ?, chosen_age_at = ? WHERE id = ?')
    .run(age, at, id);
  dropPin(ctx, id, at);
  return requireSession(ctx, id);
}

function dropPin(ctx: Ctx, id: string, at: string): void {
  ctx.db
    .prepare(
      `UPDATE sessions SET pinned_at = NULL, unpinned_at = ?
       WHERE id = ? AND pinned_at IS NOT NULL`,
    )
    .run(at, id);
}

// Pinning is no work of the session: no activity and no event.
export function pinSession(ctx: Ctx, id: string): Session {
  const session = requireSession(ctx, id);
  if (session.archivedAt !== null) {
    throw new RucherError(
      'SESSION_ARCHIVED',
      `Session ${session.name ?? shortId(session.id)} is archived`,
    );
  }
  ctx.db
    .prepare(
      `UPDATE sessions
       SET pinned_at = COALESCE(pinned_at, ?), chosen_age = NULL, chosen_age_at = NULL
       WHERE id = ?`,
    )
    .run(nowIso(ctx), id);
  return requireSession(ctx, id);
}

export function unpinSession(ctx: Ctx, id: string): Session {
  requireSession(ctx, id);
  dropPin(ctx, id, nowIso(ctx));
  return requireSession(ctx, id);
}

export function doneSession(
  ctx: Ctx,
  id: string,
  thresholds: AgeThresholds,
  overlay: ActivityOverlay = {},
): Session {
  return chooseAge(ctx, id, 'past', thresholds, overlay);
}

export function hideSession(
  ctx: Ctx,
  id: string,
  thresholds: AgeThresholds,
  overlay: ActivityOverlay = {},
): Session {
  return chooseAge(ctx, id, 'dormant', thresholds, overlay);
}

export function clearChosenAge(ctx: Ctx, id: string): void {
  ctx.db
    .prepare(
      `UPDATE sessions SET chosen_age = NULL, chosen_age_at = NULL
       WHERE id = ? AND chosen_age IS NOT NULL`,
    )
    .run(id);
}

// Stamps the date and closes the agents, with no idle check.
export function archiveSessionRow(ctx: Ctx, id: string, at: string = nowIso(ctx)): Session {
  return transaction(ctx, () => {
    requireSession(ctx, id);
    closeAgentsWhere(ctx.db, 'session = ?', [id], at);
    skipStepsWhere(ctx.db, 'session = ?', [id], at);
    dismissOpenLaunchProposals(ctx, id);
    moveSessionSpecsToDetached(ctx.db, id, at);
    ctx.db
      .prepare(
        'UPDATE sessions SET archived_at = ?, last_active_at = ?, pinned_at = NULL WHERE id = ?',
      )
      .run(at, at, id);
    return requireSession(ctx, id);
  });
}

export function dropSession(ctx: Ctx, id: string, overlay: ActivityOverlay = {}): Session {
  const session = requireSession(ctx, id);
  const live = session.status === 'running' || session.attachedTo !== null;
  if (live && sessionActivity(ctx, session, overlay) !== 'idle') {
    throw new RucherError(
      'SESSION_NOT_IDLE',
      `Session ${session.name ?? shortId(session.id)} is not idle: archive it once it is`,
    );
  }
  return archiveSessionRow(ctx, id);
}

// For a session whose process never started: only its lifecycle events point at it.
export function discardSession(ctx: Ctx, id: string): void {
  ctx.db.prepare("DELETE FROM events WHERE session = ? AND type LIKE 'session.%'").run(id);
  ctx.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
}

export function defaultSession(ctx: Ctx): Session | undefined {
  const row = ctx.db
    .prepare(
      `SELECT ${COLUMNS} FROM sessions WHERE workspace = ? AND archived_at IS NULL
       ORDER BY last_active_at DESC, rowid DESC LIMIT 1`,
    )
    .get(ctx.workspace) as SessionRow | undefined;
  return row && toSession(row);
}

export function sessionByName(ctx: Ctx, name: string): Session | undefined {
  const row = ctx.db
    .prepare(`SELECT ${COLUMNS} FROM sessions WHERE workspace = ? AND name = ?`)
    .get(ctx.workspace, name) as SessionRow | undefined;
  return row && toSession(row);
}

export const MINIMUM_ID_PREFIX = 4;

export function shortId(id: string): string {
  return id.slice(0, 8);
}

export function findSession(ctx: Ctx, reference: string): Session {
  const byName = sessionByName(ctx, reference);
  if (byName) return byName;
  const byId = getSession(ctx, reference);
  if (byId) return byId;
  const isIdPrefix = /^[0-9a-f-]+$/i.test(reference);
  if (isIdPrefix && reference.length >= MINIMUM_ID_PREFIX) {
    const rows = ctx.db
      .prepare(
        `SELECT ${COLUMNS} FROM sessions WHERE workspace = ? AND id LIKE ?
         ORDER BY last_active_at DESC, rowid DESC`,
      )
      .all(ctx.workspace, `${reference.toLowerCase()}%`) as unknown as SessionRow[];
    const [only, ...others] = rows;
    if (only && others.length === 0) return toSession(only);
    if (only) {
      const matches = rows.map((row) => shortId(row.id)).join(', ');
      throw new RucherError(
        'SESSION_AMBIGUOUS',
        `Session id "${reference}" matches several sessions: ${matches}`,
      );
    }
  }
  const hint =
    isIdPrefix && reference.length < MINIMUM_ID_PREFIX
      ? ` (an id prefix needs at least ${MINIMUM_ID_PREFIX} characters)`
      : '';
  throw new RucherError('SESSION_NOT_FOUND', `Unknown session "${reference}"${hint}`);
}

export function sessionByHarnessProcess(
  ctx: Ctx,
  id: string,
  processId: number,
): Session | undefined {
  const row = ctx.db
    .prepare(
      `SELECT ${COLUMNS} FROM sessions
       WHERE interface = ? AND harness_pid = ? AND hooked_at IS NOT NULL
       ORDER BY hooked_at DESC, rowid DESC LIMIT 1`,
    )
    .get(id, processId) as SessionRow | undefined;
  return row && toSession(row);
}

export function recordPromptVersion(ctx: Ctx, id: string, version: string | null): Session {
  requireSession(ctx, id);
  ctx.db.prepare('UPDATE sessions SET prompt_version = ? WHERE id = ?').run(version, id);
  return requireSession(ctx, id);
}

export function setParent(ctx: Ctx, id: string, parentId: string): Session {
  requireSession(ctx, id);
  requireSession(ctx, parentId);
  ctx.db.prepare('UPDATE sessions SET parent_id = ? WHERE id = ?').run(parentId, id);
  return requireSession(ctx, id);
}

export function setSessionStatus(ctx: Ctx, id: string, status: SessionStatus): Session {
  requireSession(ctx, id);
  const at = nowIso(ctx);
  ctx.db
    .prepare(
      `UPDATE sessions
       SET status = ?, last_active_at = ?,
           ended_at = CASE WHEN ? = 'running' THEN NULL WHEN ? = 'idle' THEN ? ELSE ended_at END
       WHERE id = ?`,
    )
    .run(status, at, status, status, at, id);
  return requireSession(ctx, id);
}

function refuseWhileRunning(session: Session, action: string): void {
  if (session.status === 'running') {
    throw new RucherError(
      'SESSION_RUNNING',
      `Session ${session.name ?? shortId(session.id)} is running: ${action} it once it has ended`,
    );
  }
}

// last_title keeps the harness title last seen: the old title then matches it and doesn't undo the rename.
export function renameSession(ctx: Ctx, id: string, name: string): Session {
  const session = requireSession(ctx, id);
  refuseWhileRunning(session, 'rename');
  try {
    ctx.db.prepare('UPDATE sessions SET name = ? WHERE id = ?').run(name, id);
  } catch (error) {
    nameTaken(error, name);
  }
  return requireSession(ctx, id);
}

export function promoteSession(ctx: Ctx, id: string, name?: string): Session {
  const session = requireSession(ctx, id);
  if (session.kind === 'active') {
    throw new RucherError('SESSION_KIND_INVALID', `Session ${session.name} is already active`);
  }
  const nextName = name ?? session.name;
  if (!nextName) {
    throw new RucherError('SESSION_NAME_REQUIRED', 'An active session needs a name');
  }
  if (nextName !== session.name) refuseWhileRunning(session, 'rename');
  try {
    ctx.db.prepare("UPDATE sessions SET kind = 'active', name = ? WHERE id = ?").run(nextName, id);
  } catch (error) {
    nameTaken(error, nextName);
  }
  return requireSession(ctx, id);
}

export function demoteSession(ctx: Ctx, id: string): Session {
  const session = requireSession(ctx, id);
  if (session.kind === 'temp') {
    throw new RucherError(
      'SESSION_KIND_INVALID',
      `Session ${session.name ?? shortId(session.id)} is already temp`,
    );
  }
  ctx.db.prepare("UPDATE sessions SET kind = 'temp' WHERE id = ?").run(id);
  return requireSession(ctx, id);
}

export function resetDeadSessions(ctx: Ctx, isAlive: (processId: number) => boolean): Session[] {
  const running = (
    ctx.db
      .prepare(`SELECT ${COLUMNS} FROM sessions WHERE status = 'running'`)
      .all() as unknown as SessionRow[]
  ).map(toSession);
  const dead = running.filter(
    (session) => session.harnessPid === null || !isAlive(session.harnessPid),
  );
  return dead.map((session) => endSession(ctx, session.id));
}

// Takes the session over without checking for a live holder.
export function attachSession(ctx: Ctx, id: string, holder: AttachedTo): Session {
  requireSession(ctx, id);
  ctx.db
    .prepare(
      `UPDATE sessions SET attached_to = ?, status = 'running', last_active_at = ?, ended_at = NULL,
         chosen_age = NULL, chosen_age_at = NULL, detach_asked_at = NULL
       WHERE id = ?`,
    )
    .run(JSON.stringify(holder), nowIso(ctx), id);
  return requireSession(ctx, id);
}

// The session moves to another interface: its mode follows, and so does its harness.
export function setSessionInterface(
  ctx: Ctx,
  id: string,
  iface: InterfaceId,
  harness: string | null,
): Session {
  requireSession(ctx, id);
  ctx.db
    .prepare('UPDATE sessions SET interface = ?, mode = ?, harness = ? WHERE id = ?')
    .run(iface, modeOf(iface), harness, id);
  return requireSession(ctx, id);
}

export function setHarnessRef(ctx: Ctx, id: string, harnessRef: string): Session {
  requireSession(ctx, id);
  ctx.db.prepare('UPDATE sessions SET harness_ref = ? WHERE id = ?').run(harnessRef, id);
  return requireSession(ctx, id);
}

/** True when the row changed. */
export function recordSessionRun(ctx: Ctx, id: string, run: ObservedRun): boolean {
  const columns = observedColumns(requireSession(ctx, id), run);
  if (!columns) return false;
  ctx.db
    .prepare('UPDATE sessions SET model = ?, effort = ? WHERE id = ?')
    .run(columns.model, columns.effort, id);
  return true;
}

/** Every session the server holds, in every workspace. */
export function serverSessionIds(db: DatabaseSync): string[] {
  const rows = db
    .prepare(`SELECT id FROM sessions WHERE json_extract(attached_to, '$.kind') = 'server'`)
    .all() as { id: string }[];
  return rows.map((row) => row.id);
}

// Only the holder that attached lets go: a later attach has already replaced it.
export function detachSession(
  ctx: Ctx,
  id: string,
  isHolder: (holder: AttachedTo) => boolean,
): Session {
  const session = requireSession(ctx, id);
  if (!session.attachedTo || !isHolder(session.attachedTo)) return session;
  ctx.db
    .prepare('UPDATE sessions SET attached_to = NULL, detach_asked_at = NULL WHERE id = ?')
    .run(id);
  return requireSession(ctx, id);
}

export function askDetach(ctx: Ctx, id: string): void {
  ctx.db.prepare('UPDATE sessions SET detach_asked_at = ? WHERE id = ?').run(nowIso(ctx), id);
}

export function detachAsked(ctx: Ctx, id: string): boolean {
  return !!ctx.db
    .prepare('SELECT 1 FROM sessions WHERE id = ? AND detach_asked_at IS NOT NULL')
    .get(id);
}
