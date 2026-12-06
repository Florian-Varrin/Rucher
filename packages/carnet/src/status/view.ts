import { type Agent, KIND_ACTIONS, listAgents, rootKindOf } from '../agents.ts';
import type { Ctx } from '../context.ts';
import { listFindings } from '../findings.ts';
import { kindDefOf } from '../kind-registry.ts';
import { type NoteActivity, sessionNoteActivity } from '../notes.ts';
import { listQuestions } from '../questions.ts';
import type { Session } from '../sessions.ts';
import { getTable, type TableItem, tableIsAbout } from '../table.ts';
import { getTurn, type Turn } from '../turn.ts';
import { type AgentStatus, EMOJI, isUserActionStatus, type KindInUse } from './model.ts';

export interface StatusLine {
  name: string;
  kind: string;
  tag: KindInUse;
  status: AgentStatus;
  emoji: string;
  // What the human does next, or what a running agent is, with its detail.
  action: string | null;
  note: string | null;
  pinned: boolean;
}

export interface StatusView {
  time: string;
  sessionName: string | null;
  table: TableItem | null;
  turn: Turn | null;
  waiting: StatusLine[];
  blocked: StatusLine[];
  running: StatusLine[];
  kinds: KindInUse[];
  notes: NoteActivity[];
}

export interface StatusViewOptions {
  kind?: string | undefined;
}

// A test ties the main repo up, so it comes first; then what resumes a fork; then new main-repo work;
// then what nothing waits on.
const ACTION_RANK: Record<string, number> = {
  test: 0,
  answer: 1,
  validate: 2,
  triage: 3,
  apply: 4,
  inject: 5,
};
const REST_RANK = Object.keys(ACTION_RANK).length;
// The human already put these off once: they come back only when nothing else waits.
const DEFERRED_RANK = REST_RANK + 1;

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function actionWord(agent: Agent): string {
  const { status } = agent;
  const kind = rootKindOf(agent);
  if (status === 'answer') return kind === 'plan' ? 'validate' : 'answer';
  if (status === 'review' && kind && kind !== 'implement') return KIND_ACTIONS[kind];
  if (status === 'apply' && kind === 'implement') return 'apply';
  if (status === 'test') return status;
  return status === 'discussing' ? 'discuss' : status;
}

function actionDetail(ctx: Ctx, agent: Agent, word: string): string | null {
  if (word === 'validate' || word === 'answer') {
    const open = listQuestions(ctx, agent.session, agent.name, true).length;
    if (open > 0) return plural(open, 'question');
    // Questions asked only in the report prose have no count to show.
    if (agent.status === 'answer') return 'questions';
    return 'plan';
  }
  if (word === 'triage') {
    const pending = listFindings(ctx, agent.session, agent.name, 'open');
    const blocking = pending.filter((finding) => finding.severity === 'blocking').length;
    const deferred = pending.filter((finding) => finding.decision === 'deferred').length;
    const onlyDeferred = deferred > 0 && deferred === pending.length;
    const parts = [
      onlyDeferred ? `${deferred} deferred` : null,
      !onlyDeferred && pending.length > 0 ? plural(pending.length, 'finding') : null,
      blocking > 0 ? `(${blocking} blocking)` : null,
      agent.target ? `→ ${agent.target}` : null,
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(' ') : null;
  }
  return null;
}

function waitingAction(ctx: Ctx, agent: Agent): string {
  const word = actionWord(agent);
  const detail = actionDetail(ctx, agent, word);
  return detail ? `${word} · ${detail}` : word;
}

function runningAction(agent: Agent): string | null {
  return agent.promotedFrom ? `promoted from ${agent.promotedFrom}` : null;
}

function onlyDeferred(ctx: Ctx, agent: Agent): boolean {
  const open = listFindings(ctx, agent.session, agent.name, 'open');
  return open.length > 0 && open.every((finding) => finding.decision === 'deferred');
}

function rankOf(ctx: Ctx, agent: Agent): number {
  if (agent.status === 'answer') return ACTION_RANK.answer as number;
  const word = actionWord(agent);
  if (word === 'triage' && agent.status === 'review' && onlyDeferred(ctx, agent)) {
    return DEFERRED_RANK;
  }
  return ACTION_RANK[word] ?? REST_RANK;
}

function compareWaiting(ranks: Map<number, number>, left: Agent, right: Agent): number {
  if (left.queueOrder !== null || right.queueOrder !== null) {
    if (left.queueOrder === null) return 1;
    if (right.queueOrder === null) return -1;
    return left.queueOrder - right.queueOrder;
  }
  return (
    (ranks.get(left.id) as number) - (ranks.get(right.id) as number) ||
    left.statusSince.localeCompare(right.statusSince) ||
    left.name.localeCompare(right.name)
  );
}

function kindInUse(agent: Agent): KindInUse {
  const { name, abbr } = kindDefOf(agent);
  return { name, abbr };
}

function toLine(agent: Agent, action: string | null): StatusLine {
  return {
    name: agent.name,
    kind: agent.kind,
    tag: kindInUse(agent),
    status: agent.status,
    emoji: agent.status === 'closed' ? '' : EMOJI[agent.status],
    action,
    note: agent.note,
    pinned: agent.queueOrder !== null,
  };
}

export function formatClock(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

export function buildStatusView(
  ctx: Ctx,
  session: Session,
  options: StatusViewOptions = {},
): StatusView {
  const all = listAgents(ctx, session.id);
  const open = new Set(all.map((agent) => agent.name));
  // Nothing releases a blocked agent: it waits only while its blocker is still open.
  const isBlocked = (agent: Agent) => agent.blockedOn !== null && open.has(agent.blockedOn);
  const agents = all.filter((agent) => !options.kind || agent.kind === options.kind);
  const table = getTable(ctx, session.id) ?? null;
  const handed = agents.filter((agent) => isUserActionStatus(agent.status));
  // An agent named on the Main line is the main agent's business, not waiting on the human.
  const ranks = new Map(handed.map((agent) => [agent.id, rankOf(ctx, agent)]));
  const waiting = handed
    .filter((agent) => !isBlocked(agent) && !tableIsAbout(table, agent.name))
    .sort((left, right) => compareWaiting(ranks, left, right))
    .map((agent) => toLine(agent, waitingAction(ctx, agent)));
  // Whatever its status, even one registered as running before its launch.
  const blocked = agents.filter(isBlocked).map((agent) => toLine(agent, `→ ${agent.blockedOn}`));
  const running = agents
    .filter((agent) => agent.status === 'running' && !isBlocked(agent))
    .map((agent) => toLine(agent, runningAction(agent)));
  return {
    time: formatClock(ctx.now()),
    sessionName: session.name,
    table,
    turn: getTurn(ctx, session.id),
    waiting,
    blocked,
    running,
    kinds: [...waiting, ...blocked, ...running].map((line) => line.tag),
    notes: sessionNoteActivity(ctx, session.id),
  };
}
