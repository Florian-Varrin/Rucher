import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { type Ctx, nowIso } from './context.ts';
import { CarnetError } from './errors.ts';
import { logEvent, type LogEventInput } from './events.ts';
import { type AgentStatus, isAgentStatus } from './status/model.ts';
import { sanitizeNote } from './status/note.ts';

export const AGENT_KINDS = ['research', 'plan', 'implement', 'review'] as const;

export type AgentKind = (typeof AGENT_KINDS)[number];

export const KIND_REQUIRED = 'kind is required: research, plan, implement or review';

export const KIND_ACTIONS = {
  research: 'inject',
  plan: 'validate',
  implement: 'apply',
  review: 'triage',
} as const satisfies Record<AgentKind, string>;

export type KindAction = (typeof KIND_ACTIONS)[AgentKind];

export function isAgentKind(value: unknown): value is AgentKind {
  return typeof value === 'string' && (AGENT_KINDS as readonly string[]).includes(value);
}

// An agent keeps its name when promoted, so a kind in its name would turn false.
const KIND_WORDS = new Set([
  ...AGENT_KINDS,
  'rs',
  'pl',
  'im',
  'rv',
  'impl',
  'implementation',
  'planning',
  'analyze',
  'analysis',
  'an',
]);

export function kindWordIn(name: string): string | undefined {
  return name
    .toLowerCase()
    .split(/[-_.\s]+/)
    .find((segment) => KIND_WORDS.has(segment));
}

function kindInNameText(name: string, word: string): string {
  const rest = name
    .split(/[-_.\s]+/)
    .filter((segment) => segment.toLowerCase() !== word)
    .join('-');
  const example = rest && !kindWordIn(rest) ? rest : 'cache-ttl';
  return `Agent name "${name}" holds the kind word "${word}", but an agent keeps its name when promoted: name it after its task, like "${example}"`;
}

const MAIN_TARGET = /^main(?::(.+))?$/;

export function mainTargetRange(target: string): string | null | undefined {
  const match = MAIN_TARGET.exec(target);
  return match ? (match[1]?.trim() ?? null) : undefined;
}

export interface Agent {
  session: string;
  name: string;
  kind: AgentKind;
  promotedFrom: AgentKind | null;
  // A review's target: an implement agent name, or main[:<range>].
  target: string | null;
  // Another open agent of the session this one waits on; the view derives Waiting on agents from it.
  blockedOn: string | null;
  task: string | null;
  status: AgentStatus;
  note: string | null;
  reportPath: string | null;
  baseCommit: string | null;
  worktree: string | null;
  sandbox: string | null;
  queueOrder: number | null;
  hostAgentId: string | null;
  pendingStatus: AgentStatus | null;
  doneAt: string | null;
  startedAt: string;
  updatedAt: string;
  // When the status last changed, so Waiting on you can put the longest waiting first.
  statusSince: string;
}

export interface StartAgentInput {
  name: string;
  task: string;
  kind: AgentKind;
  target?: string | undefined;
  baseCommit?: string | undefined;
  worktree?: string | undefined;
  // Absolute, under the run directory's sandboxes folder.
  sandbox?: string | undefined;
}

export const SANDBOX_KINDS: readonly AgentKind[] = ['research', 'plan'];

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
}

export interface ListAgentsOptions {
  includeClosed?: boolean;
}

export interface AgentRow {
  session: string;
  name: string;
  kind: AgentKind;
  promoted_from: AgentKind | null;
  target: string | null;
  blocked_on: string | null;
  task: string | null;
  status: AgentStatus;
  note: string | null;
  report_path: string | null;
  base_commit: string | null;
  worktree: string | null;
  sandbox: string | null;
  queue_order: number | null;
  host_agent_id: string | null;
  pending_status: AgentStatus | null;
  done_at: string | null;
  started_at: string;
  updated_at: string;
  status_since: string | null;
}

export function toAgent(row: AgentRow): Agent {
  return {
    session: row.session,
    name: row.name,
    kind: row.kind,
    promotedFrom: row.promoted_from,
    target: row.target,
    blockedOn: row.blocked_on,
    task: row.task,
    status: row.status,
    note: row.note,
    reportPath: row.report_path,
    baseCommit: row.base_commit,
    worktree: row.worktree,
    sandbox: row.sandbox,
    queueOrder: row.queue_order,
    hostAgentId: row.host_agent_id,
    pendingStatus: row.pending_status,
    doneAt: row.done_at,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    statusSince: row.status_since ?? row.updated_at,
  };
}

export const REPORTING_NOTE = 'reporting';
export const PUBLISH_FALLBACK_MILLISECONDS = 120_000;

// A pin and a waiting age belong to one status: both reset when it changes.
function statusChangeSql(next: string): string {
  return `status_since = CASE WHEN status = ${next} THEN status_since ELSE ? END,
    queue_order = CASE WHEN status = ${next} THEN queue_order ELSE NULL END`;
}

function statusChangeArgs(next: string, at: string): string[] {
  return [next, at, next];
}

// Closing ends every pending step too: a stray pending_status would reopen the agent on the next read.
const CLOSE_SET = `status = 'closed', pending_status = NULL, queue_order = NULL, blocked_on = NULL,
  status_since = ?, updated_at = ?`;

// `where` is a constant SQL clause; its values are bound through `params`, never inlined.
export function closeAgentsWhere(
  db: DatabaseSync,
  where: string,
  params: SQLInputValue[],
  at: string,
): number {
  return Number(
    db
      .prepare(`UPDATE agents SET ${CLOSE_SET} WHERE status != 'closed' AND (${where})`)
      .run(at, at, ...params).changes,
  );
}

export function moveAgentStatus(
  ctx: Ctx,
  session: string,
  name: string,
  status: AgentStatus,
  note: string | null,
): void {
  const at = nowIso(ctx);
  ctx.db
    .prepare(
      `UPDATE agents SET status = ?, note = ?, ${statusChangeSql('?')}, updated_at = ?
       WHERE session = ? AND name = ?`,
    )
    .run(status, note, ...statusChangeArgs(status, at), at, session, name);
}

export function publishPending(ctx: Ctx, session: string, name: string): void {
  const row = ctx.db
    .prepare('SELECT pending_status, report_path FROM agents WHERE session = ? AND name = ?')
    .get(session, name) as Pick<AgentRow, 'pending_status' | 'report_path'> | undefined;
  if (!row?.pending_status) return;
  ctx.db
    .prepare(
      `UPDATE agents SET status = pending_status, pending_status = NULL, note = NULL,
         ${statusChangeSql('pending_status')}, updated_at = ?
       WHERE session = ? AND name = ? AND status != 'closed'`,
    )
    .run(nowIso(ctx), nowIso(ctx), session, name);
  logEvent(ctx, session, { type: 'finished', agent: name, link: row.report_path ?? undefined });
}

// Covers a paired fork whose SubagentStop never arrives (crash, hook timeout).
function publishOverdue(ctx: Ctx, session: string): void {
  const before = new Date(ctx.now().getTime() - PUBLISH_FALLBACK_MILLISECONDS).toISOString();
  const rows = ctx.db
    .prepare(
      "SELECT name FROM agents WHERE session = ? AND pending_status IS NOT NULL AND done_at <= ? AND status != 'closed'",
    )
    .all(session, before) as unknown as Pick<AgentRow, 'name'>[];
  for (const row of rows) publishPending(ctx, session, row.name);
}

export function getAgent(ctx: Ctx, session: string, name: string): Agent | undefined {
  publishOverdue(ctx, session);
  const row = ctx.db
    .prepare('SELECT * FROM agents WHERE session = ? AND name = ?')
    .get(session, name) as AgentRow | undefined;
  return row && toAgent(row);
}

export function requireAgent(ctx: Ctx, session: string, name: string): Agent {
  const agent = getAgent(ctx, session, name);
  if (!agent) throw new CarnetError('AGENT_NOT_FOUND', `No agent "${name}" in this session`);
  return agent;
}

// A review reads a finished diff: a running target is still moving, a closed one is already in main.
function checkReviewTarget(ctx: Ctx, session: string, target: string): void {
  if (mainTargetRange(target) !== undefined) return;
  const agent = getAgent(ctx, session, target);
  if (!agent || agent.kind !== 'implement') {
    throw new CarnetError(
      'INVALID_TARGET',
      `Target "${target}" is not an implement agent of this session; use its name, or main[:<range>]`,
    );
  }
  if (agent.status === 'running') {
    throw new CarnetError('INVALID_TARGET', `Target "${target}" is still running`);
  }
  if (agent.status === 'closed') {
    throw new CarnetError(
      'INVALID_TARGET',
      `Target "${target}" is closed; review main[:<range>] instead`,
    );
  }
}

export function startAgent(ctx: Ctx, session: string, input: StartAgentInput): Agent {
  const name = sanitizeNote(input.name);
  const word = kindWordIn(name);
  if (word) throw new CarnetError('INVALID_NAME', kindInNameText(name, word));
  const kind = input.kind;
  if (!isAgentKind(kind)) throw new CarnetError('INVALID_KIND', KIND_REQUIRED);
  if (input.worktree && kind !== 'implement') {
    throw new CarnetError(
      'INVALID_KIND',
      `A worktree means an implement agent: start ${name} with kind implement, or promote a research or plan agent with agent_promote`,
    );
  }
  const target = input.target?.trim() || null;
  if (kind === 'review' && !target) {
    throw new CarnetError(
      'INVALID_TARGET',
      'A review needs a target: an implement agent name, or main[:<range>]',
    );
  }
  if (kind !== 'review' && target) {
    throw new CarnetError('INVALID_TARGET', 'Only a review agent takes a target');
  }
  if (target) checkReviewTarget(ctx, session, target);
  if (input.sandbox) checkSandbox(ctx, session, name, kind, input.sandbox);
  const existing = getAgent(ctx, session, name);
  if (existing && existing.status !== 'closed') {
    throw new CarnetError('AGENT_EXISTS', `Agent "${name}" is already open in this session`);
  }
  if (existing) {
    ctx.db.prepare('DELETE FROM agents WHERE session = ? AND name = ?').run(session, name);
  }
  const at = nowIso(ctx);
  ctx.db
    .prepare(
      `INSERT INTO agents (session, name, kind, target, task, status, base_commit, worktree,
         sandbox, started_at, updated_at, status_since)
       VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      session,
      name,
      kind,
      target,
      input.task,
      input.baseCommit ?? null,
      input.worktree ?? null,
      input.sandbox ?? null,
      at,
      at,
      at,
    );
  logEvent(ctx, session, { type: 'started', agent: name, note: input.task });
  return requireAgent(ctx, session, name);
}

function checkSandbox(
  ctx: Ctx,
  session: string,
  name: string,
  kind: AgentKind,
  sandbox: string,
): void {
  if (!SANDBOX_KINDS.includes(kind)) {
    throw new CarnetError(
      'INVALID_KIND',
      `Only a research or plan agent gets a sandbox; ${name} is ${kind}`,
    );
  }
  const holder = ctx.db
    .prepare(
      `SELECT agents.name FROM agents JOIN sessions ON sessions.id = agents.session
       WHERE agents.sandbox = ? AND sessions.workspace = (SELECT workspace FROM sessions WHERE id = ?)
         AND NOT (agents.session = ? AND agents.name = ?)`,
    )
    .get(sandbox, session, session, name) as { name: string } | undefined;
  if (holder) {
    throw new CarnetError('INVALID_SANDBOX', `${sandbox} is already the sandbox of ${holder.name}`);
  }
}

// Cleared once the folder is gone, so a later agent may take the same path.
export function clearSandbox(ctx: Ctx, session: string, name: string): void {
  ctx.db
    .prepare('UPDATE agents SET sandbox = NULL WHERE session = ? AND name = ?')
    .run(session, name);
}

// Without a session: every session of the workspace.
export function closedSandboxes(
  ctx: Ctx,
  session?: string,
): { session: string; name: string; sandbox: string }[] {
  const where = session
    ? 'agents.session = ?'
    : 'agents.session IN (SELECT id FROM sessions WHERE workspace = ?)';
  return ctx.db
    .prepare(
      `SELECT session, name, sandbox FROM agents
       WHERE ${where} AND status = 'closed' AND sandbox IS NOT NULL`,
    )
    .all(session ?? ctx.workspace) as unknown as {
    session: string;
    name: string;
    sandbox: string;
  }[];
}

function checkBlocker(ctx: Ctx, session: string, name: string, blocker: string): void {
  if (blocker === name) {
    throw new CarnetError('INVALID_BLOCKER', `Agent "${name}" can't wait on itself`);
  }
  const seen = new Set([name]);
  let current = getAgent(ctx, session, blocker);
  if (!current || current.status === 'closed') {
    throw new CarnetError('INVALID_BLOCKER', `"${blocker}" is not an open agent of this session`);
  }
  while (current?.blockedOn && current.status !== 'closed') {
    if (seen.has(current.blockedOn)) {
      throw new CarnetError(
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
    throw new CarnetError(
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
  if (current.pendingStatus) publishPending(ctx, session, name);
  ctx.db
    .prepare(
      `UPDATE agents SET note = ?, ${statusChangeSql('?')}, status = ?,
         report_path = COALESCE(?, report_path), blocked_on = ?, updated_at = ? WHERE session = ? AND name = ?`,
    )
    .run(
      note,
      ...statusChangeArgs(input.status, nowIso(ctx)),
      input.status,
      input.reportPath ?? null,
      blockedOn,
      nowIso(ctx),
      session,
      name,
    );
  return requireAgent(ctx, session, name);
}

// A review's findings wait in 👀 review for triage.
export function statusWhenDone(kind: AgentKind, hasQuestions: boolean): AgentStatus {
  if (hasQuestions) return 'answer';
  return kind === 'implement' ? 'apply' : 'review';
}

export function finishAgent(
  ctx: Ctx,
  session: string,
  name: string,
  input: FinishAgentInput,
): Agent {
  const agent = requireAgent(ctx, session, name);
  const status = statusWhenDone(agent.kind, input.hasQuestions);
  const at = nowIso(ctx);
  // A paired fork keeps writing its final message after agent_done; SubagentStop marks the real end.
  ctx.db
    .prepare(
      'UPDATE agents SET pending_status = ?, note = ?, report_path = ?, done_at = ?, updated_at = ? WHERE session = ? AND name = ?',
    )
    .run(status, REPORTING_NOTE, input.reportPath, at, at, session, name);
  if (!agent.hostAgentId) publishPending(ctx, session, name);
  return requireAgent(ctx, session, name);
}

// Once the questions are answered, a plan agent's plan still waits for validation.
export function statusAfterAnswers(kind: AgentKind): 'apply' | 'review' {
  return kind === 'implement' ? 'apply' : 'review';
}

export function closeAgent(
  ctx: Ctx,
  session: string,
  name: string,
  event: Omit<LogEventInput, 'agent'>,
): Agent {
  requireAgent(ctx, session, name);
  ctx.db
    .prepare(`UPDATE agents SET ${CLOSE_SET} WHERE session = ? AND name = ?`)
    .run(nowIso(ctx), nowIso(ctx), session, name);
  logEvent(ctx, session, { ...event, agent: name });
  return requireAgent(ctx, session, name);
}

export function dropAgent(ctx: Ctx, session: string, name: string, reason?: string): Agent {
  return closeAgent(ctx, session, name, { type: 'dropped', note: reason });
}

const PROMOTIONS: Readonly<Partial<Record<AgentKind, readonly AgentKind[]>>> = {
  research: ['plan', 'implement'],
  plan: ['implement'],
};

export const PROMOTE_KIND_REQUIRED =
  'kind is required: plan or implement for a research agent, implement for a plan one';

export interface PromoteAgentInput {
  kind: AgentKind | undefined;
  worktree?: string | undefined;
  baseCommit?: string | undefined;
}

export function promoteAgent(
  ctx: Ctx,
  session: string,
  name: string,
  input: PromoteAgentInput,
): Agent {
  const agent = requireAgent(ctx, session, name);
  const target = input.kind;
  if (!isAgentKind(target)) throw new CarnetError('INVALID_KIND', PROMOTE_KIND_REQUIRED);
  const allowed = PROMOTIONS[agent.kind] ?? [];
  if (!allowed.includes(target)) {
    throw new CarnetError(
      'INVALID_KIND',
      allowed.length === 0
        ? `A ${agent.kind} agent is never promoted; only research and plan are`
        : `${name} is ${agent.kind}: it is promoted to ${allowed.join(' or ')}, not ${target}`,
    );
  }
  if (input.worktree && target !== 'implement') {
    throw new CarnetError(
      'INVALID_KIND',
      `A worktree means an implement agent: promote ${name} with kind implement`,
    );
  }
  ctx.db
    .prepare(
      `UPDATE agents SET kind = ?, promoted_from = ?, status = 'running',
         pending_status = NULL, note = NULL, blocked_on = NULL, worktree = COALESCE(?, worktree),
         base_commit = COALESCE(?, base_commit), queue_order = NULL, status_since = ?, updated_at = ?
       WHERE session = ? AND name = ?`,
    )
    .run(
      target,
      agent.kind,
      input.worktree ?? null,
      input.baseCommit ?? null,
      nowIso(ctx),
      nowIso(ctx),
      session,
      name,
    );
  logEvent(ctx, session, { type: 'promoted', agent: name, note: `${agent.kind} to ${target}` });
  return requireAgent(ctx, session, name);
}

export function listAgents(ctx: Ctx, session: string, options: ListAgentsOptions = {}): Agent[] {
  publishOverdue(ctx, session);
  const where = options.includeClosed ? '' : "AND status != 'closed'";
  const rows = ctx.db
    .prepare(`SELECT * FROM agents WHERE session = ? ${where} ORDER BY started_at ASC, name ASC`)
    .all(session) as unknown as unknown as AgentRow[];
  return rows.map(toAgent);
}

export function reorderQueue(ctx: Ctx, session: string, names: string[]): Agent[] {
  const at = nowIso(ctx);
  ctx.db.prepare('UPDATE agents SET queue_order = NULL WHERE session = ?').run(session);
  const update = ctx.db.prepare(
    'UPDATE agents SET queue_order = ?, updated_at = ? WHERE session = ? AND name = ?',
  );
  names.forEach((name, index) => {
    update.run(index + 1, at, session, sanitizeNote(name));
  });
  return listAgents(ctx, session);
}
