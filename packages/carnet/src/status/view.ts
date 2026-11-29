import { type Agent, listAgents } from '../agents.ts';
import type { Ctx } from '../context.ts';
import { type NoteActivity, sessionNoteActivity } from '../notes.ts';
import type { Session } from '../sessions.ts';
import { getTable, type TableItem, tableIsAbout } from '../table.ts';
import { getTurn, type Turn } from '../turn.ts';
import { type AgentStatus, EMOJI, isUserActionStatus } from './model.ts';

export interface StatusLine {
  name: string;
  status: AgentStatus;
  emoji: string;
  note: string | null;
}

export interface StatusView {
  time: string;
  sessionName: string | null;
  table: TableItem | null;
  turn: Turn | null;
  waiting: StatusLine[];
  running: StatusLine[];
  notes: NoteActivity[];
}

const BUCKET: Partial<Record<AgentStatus, number>> = { answer: 0, review: 1 };

function bucketOf(status: AgentStatus): number {
  return BUCKET[status] ?? 2;
}

function compareWaiting(left: Agent, right: Agent): number {
  if (left.queueOrder !== null || right.queueOrder !== null) {
    if (left.queueOrder === null) return 1;
    if (right.queueOrder === null) return -1;
    return left.queueOrder - right.queueOrder;
  }
  return (
    bucketOf(left.status) - bucketOf(right.status) || left.startedAt.localeCompare(right.startedAt)
  );
}

function toLine(agent: Agent): StatusLine {
  return {
    name: agent.name,
    status: agent.status,
    emoji: agent.status === 'closed' ? '' : EMOJI[agent.status],
    note: agent.note,
  };
}

export function formatClock(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

export function buildStatusView(ctx: Ctx, session: Session): StatusView {
  const agents = listAgents(ctx, session.id);
  const table = getTable(ctx, session.id) ?? null;
  // An agent named on the Main line is the main agent's business, not waiting on the human.
  const waiting = agents
    .filter((agent) => isUserActionStatus(agent.status) && !tableIsAbout(table, agent.name))
    .sort(compareWaiting)
    .map(toLine);
  const running = agents.filter((agent) => agent.status === 'running').map(toLine);
  return {
    time: formatClock(ctx.now()),
    sessionName: session.name,
    table,
    turn: getTurn(ctx, session.id),
    waiting,
    running,
    notes: sessionNoteActivity(ctx, session.id),
  };
}
