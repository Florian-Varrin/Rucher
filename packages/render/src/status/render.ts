import { DEFAULT_INTERFACE } from '@rucher/protocol';
import type { TableItem } from '@rucher/carnet';
import type { Turn } from '@rucher/carnet';
import { type AgentStatus } from '@rucher/carnet';
import {
  EMOJI,
  kindLegend,
  kindTag,
  LEGEND,
  MAIN_FAILED_EMOJI,
  MAIN_WAITING_EMOJI,
  PERMISSION_EMOJI,
  MAIN_WORKING_EMOJI,
} from './symbols.ts';
import type { AgentView, SessionView, StatusView } from '@rucher/carnet';
import { runTag } from './run-tag.ts';
import { CONTEXT_HINT, contextHint } from '../agents/compaction.ts';
import { PAUSED_NOTE, WAITING_NOTE } from '../agents/machine.ts';
import { COMMANDS_HEADER, commandLine } from '../agents/room.ts';
import { LEVEL_WORDS, type RoomView } from '@rucher/protocol';

// The interface shows only when it is not the default one.
export function sessionTitle(session: Pick<SessionView, 'id' | 'name' | 'interface'>): string {
  const name = session.name ?? session.id.slice(0, 8);
  return session.interface === DEFAULT_INTERFACE ? name : `${name} [${session.interface}]`;
}

export interface DoneBlockers {
  // Agents waiting on the user, in a turn, and left unfinished with none.
  waiting: number;
  working: number;
  unfinished: number;
  // Whether the main's turn runs.
  main: boolean;
}

const counted = (count: number) => (count === 1 ? '1 agent is' : `${count} agents are`);

// Why a session that is not idle cannot be marked done.
export function doneBlockedText(
  activity: 'running' | 'waiting',
  { waiting, working, unfinished, main }: DoneBlockers,
): string {
  if (activity === 'waiting') {
    return waiting > 0 ? `${counted(waiting)} waiting on you` : 'the session is waiting on you';
  }
  if (working > 0) return `${counted(working)} working`;
  if (main || unfinished === 0) return 'the session is working';
  return unfinished === 1 ? '1 agent has not finished' : `${unfinished} agents have not finished`;
}

export const MAIN_HEADER = 'Main';
export const MAIN_WORKING_SUFFIX = '(main working)';
export const NO_JOB_HEADER = 'No job';
export const JOB_HEADER_PATTERN = new RegExp(`^(?:Job \\d+ · |${NO_JOB_HEADER}$)`);
export const WAITING_HEADER = 'Waiting on you';
export const MAIN_WAITING_SUFFIX = '(waiting on you)';
export const MAIN_FAILED_SUFFIX = '(turn failed)';
export const CONTEXT_HINT_SUFFIX = ` · ${CONTEXT_HINT}`;

export function renderTableLine(item: TableItem): string {
  return `${EMOJI[item.status ?? 'discussing']} ${item.text}`;
}

// A model reads "you" as itself, so what one reads names the user.
export type Reader = 'human' | 'model';

const TURN_MARKS = {
  working: { emoji: MAIN_WORKING_EMOJI, suffix: MAIN_WORKING_SUFFIX, alone: 'main working' },
  waiting: { emoji: MAIN_WAITING_EMOJI, suffix: MAIN_WAITING_SUFFIX, alone: 'waiting on you' },
  failed: { emoji: MAIN_FAILED_EMOJI, suffix: MAIN_FAILED_SUFFIX, alone: 'turn failed' },
} as const;

const forModel = (text: string) => text.replace('waiting on you', 'waiting on the user');

export const MAIN_IDLE = 'idle';

export function renderMainLine(
  item: TableItem | null,
  turn: Turn | null,
  reader: Reader = 'human',
  permission = false,
): string {
  if (!turn) return item ? renderTableLine(item) : MAIN_IDLE;
  const mark =
    permission && turn === 'waiting'
      ? { ...TURN_MARKS.waiting, emoji: PERMISSION_EMOJI }
      : TURN_MARKS[turn];
  const worded = (text: string) => (reader === 'model' ? forModel(text) : text);
  return item
    ? `${mark.emoji} ${item.text} ${worded(mark.suffix)}`
    : `${mark.emoji} ${worded(mark.alone)}`;
}

export function formatClock(date: Date): string {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

export function statusEmoji(status: AgentStatus): string {
  return status === 'closed' ? '' : EMOJI[status];
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export const APPROVED_MARK = '✅';

/** An agent's open findings in a word or two. */
export function findingsCount(pending: number, deferred: number, blocking = 0): string | null {
  const allDeferred = deferred > 0 && deferred === pending;
  const counted = allDeferred
    ? `${deferred} deferred`
    : pending > 0
      ? plural(pending, 'finding')
      : null;
  return counted && blocking > 0 ? `${counted}, ${blocking} blocking` : counted;
}

function actionDetail(agent: AgentView): string | null {
  const { questions = 0, findings } = agent.detail;
  if (agent.action === 'validate' || agent.action === 'answer') {
    if (questions > 0) return plural(questions, 'question');
    // Questions asked only in the report prose have no count to show.
    return agent.status === 'answer' ? 'questions' : 'plan';
  }
  if (agent.action === 'unblock') return `environment: ${agent.blockedCause ?? '?'}`;
  if (agent.action !== 'triage') return null;
  const pending = findings?.pending ?? 0;
  const deferred = findings?.deferred ?? 0;
  const blocking = findings?.blocking ?? 0;
  const parts = [
    findingsCount(pending, deferred, blocking),
    agent.target ? `→ ${agent.target}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : null;
}

/** The wait of a running agent the machine has no room for. */
function roomWait(agent: AgentView): string | null {
  if (agent.stopped || agent.status !== 'running' || !agent.waitingForRoom) return null;
  // Only a big load is worth a word.
  const word = agent.level! >= 3 ? ` (${LEVEL_WORDS[agent.level!]})` : '';
  return `${WAITING_NOTE}${word}`;
}

// A note that tells the wait or the pause again keeps only what it adds.
function noteBeside(agent: AgentView): string | null {
  if (!agent.note) return null;
  if (agent.state === 'paused' && agent.note.startsWith(PAUSED_NOTE)) return null;
  const prefix = `${WAITING_NOTE}: `;
  const told = roomWait(agent) !== null && agent.note.toLowerCase().startsWith(prefix);
  return told ? agent.note.slice(prefix.length) : agent.note;
}

/** What the human does next on a waiting agent, what a blocked one waits on, what a running one is. */
export function agentAction(agent: AgentView): string | null {
  if (agent.blocked) return `→ ${agent.blockedOn}`;
  if (agent.expected) return `→ ${agent.expected}`;
  if (agent.status === 'running') {
    const wait = roomWait(agent);
    if (wait) return wait;
    if (agent.promotedFrom) return `promoted from ${agent.promotedFrom}`;
    return agent.origin ? `from ${agent.origin}` : null;
  }
  const detail = actionDetail(agent);
  const text = detail ? `${agent.action} · ${detail}` : agent.action;
  if (agent.later === 'plain') return `${text} · later`;
  return agent.recalled ? `${text} · back from ${agent.laterAfter}` : text;
}

const RUNNING_VERBS: Record<string, string> = {
  plan: 'planning',
  review: 'reviewing',
  research: 'researching',
};

export const STOPPED_EMOJI = '⏹';

/** Agents at work counted by whether something runs them. */
export function atWorkCounts(agents: readonly AgentView[]) {
  const stopped = (kind: 'down' | 'paused') =>
    agents.filter((agent) => agent.state === kind).length;
  const down = stopped('down');
  const paused = stopped('paused');
  return { running: agents.length - down - paused, down, paused };
}

/** An agent's state for a client with no room for the next action: `2 questions`, `planning`. */
export function agentDoing(agent: AgentView): string {
  if (agent.blocked) return agent.blockedOn ? `→ ${agent.blockedOn}` : 'blocked';
  if (agent.expected) return `→ ${agent.expected}`;
  if (agent.status === 'running') {
    if (agent.stopped) return agent.state!;
    return roomWait(agent) ?? RUNNING_VERBS[agent.kind] ?? 'working';
  }
  const { questions = 0, findings } = agent.detail;
  if (agent.action === 'validate' || agent.action === 'answer') {
    if (questions > 0) return plural(questions, 'question');
    return agent.status === 'answer' ? 'questions' : 'plan';
  }
  if (agent.action === 'unblock') return 'blocked';
  if (agent.action === 'triage' && findings && findings.pending > 0) {
    return findingsCount(findings.pending, findings.deferred)!;
  }
  return agent.action;
}

function agentEmoji(agent: AgentView): string {
  if (agent.state === 'paused') return '⏸';
  return agent.stopped ? STOPPED_EMOJI : statusEmoji(agent.status);
}

function stopText(agent: AgentView): string | null {
  return agent.stopped ? `${agent.state}: ${agent.stopped.cause}` : null;
}

function labelOf(agent: AgentView, tag: string | null): string {
  return tag ? `${agent.name} ${tag}` : agent.name;
}

export function agentMark(agent: AgentView): string {
  return agent.planApproved && !agent.stopped ? APPROVED_MARK : agentEmoji(agent);
}

export function renderAgentLine(
  agent: AgentView,
  nameWidth = 0,
  text: string | null = agentAction(agent),
  tag: string | null = null,
): string {
  const label = labelOf(agent, tag);
  const head = `${agentMark(agent)} ${kindTag(agent.abbr)} ${label}`;
  const shown = [stopText(agent), text].filter(Boolean).join(' · ');
  const action = shown ? ` ${' '.repeat(Math.max(nameWidth - label.length, 0))} ${shown}` : '';
  const note = noteBeside(agent);
  return note ? `${head}${action} — ${note}` : `${head}${action}`;
}

export interface SectionOptions {
  // Each agent's and the main's harness, model and effort: for the human's pane only.
  runTags?: boolean | undefined;
  reader?: Reader | undefined;
  // What waits, when more than the view's agents; a title stands for what has no agent row.
  waiting?: readonly (AgentView | string)[] | undefined;
  // For the supervisor only: an agent cannot narrow its own scope.
  contextHints?: boolean | undefined;
  // From the server that shares out the points.
  room?: RoomView | undefined;
  // The main waits on a permission, not a question.
  permission?: boolean | undefined;
}

// What the server says of an agent's room; why it waits now replaces what its note holds.
function inRoom(agent: AgentView, room: RoomView | undefined): { agent: AgentView; text?: string } {
  const wait = room?.waits.find(({ id }) => id === agent.id)?.text;
  if (wait && roomWait(agent)) return { agent: { ...agent, note: wait } };
  const text = wait ?? room?.agents.find(({ id }) => id === agent.id)?.text;
  return text ? { agent, text } : { agent };
}

/** The heavy commands as a section, nothing when there is none. */
export function commandLines(
  commands: RoomView['commands'],
  now: Date,
  session?: string,
): string[] {
  if (commands.length === 0) return [];
  return [
    COMMANDS_HEADER,
    ...commands.map(
      (one) =>
        `  ${one.state === 'running' ? EMOJI.running : '🕐'} ${commandLine(one, now, session)}`,
    ),
  ];
}

export function renderSections(view: SessionView, options: SectionOptions = {}): string {
  const tagOf = (run: Parameters<typeof runTag>[0]) => (options.runTags ? runTag(run) : null);
  // Aligns the actions of one section, so the eye reads them as a column.
  const widthOf = (agents: readonly AgentView[]) =>
    Math.max(0, ...agents.map((agent) => labelOf(agent, tagOf(agent)).length));
  const line = (row: AgentView, width: number) => {
    const { agent, text: load } = inRoom(row, options.room);
    const action = [agentAction(agent), load].filter(Boolean).join(' · ');
    const text = renderAgentLine(agent, width, action, tagOf(agent));
    return options.contextHints && contextHint(agent) ? `${text}${CONTEXT_HINT_SUFFIX}` : text;
  };
  const out: string[] = [];
  const mainTag = tagOf(view);
  // Always shown, so the sections below never jump when a turn starts or ends.
  out.push(
    mainTag ? `${MAIN_HEADER} ${mainTag}` : MAIN_HEADER,
    `  ${renderMainLine(view.main, view.turn, options.reader, options.permission)}`,
    '',
  );
  out.push(options.reader === 'model' ? 'Waiting on the user' : WAITING_HEADER);
  const waiting = options.waiting ?? view.waiting;
  if (waiting.length === 0) out.push('  nothing');
  const waitingWidth = widthOf(waiting.filter((row) => typeof row !== 'string'));
  waiting.forEach((row, index) => {
    const text =
      typeof row === 'string' ? ` ${row}` : `${row.pinned ? '📌' : ''} ${line(row, waitingWidth)}`;
    out.push(`  ${index + 1}.${text}`);
  });
  const jobIds = new Set(view.jobs.map((job) => job.id));
  const blocks = [
    ...view.jobs.map((job) => ({
      header: `Job ${job.id} · ${job.title}`,
      agents: view.agents.filter((agent) => agent.job === job.id),
    })),
    {
      header: NO_JOB_HEADER,
      agents: view.agents.filter((agent) => agent.job === null || !jobIds.has(agent.job)),
    },
  ];
  for (const { header, agents } of blocks) {
    if (agents.length === 0) continue;
    out.push('', header);
    const width = widthOf(agents);
    for (const agent of agents) out.push(`  ${line(agent, width)}`);
  }
  return out.join('\n');
}

// The text a resumed conversation reads.
export function renderStatus(view: StatusView): string {
  const kinds = kindLegend(view.kinds);
  const sections = view.sessions.map((session) => renderSections(session, { reader: 'model' }));
  return [
    formatClock(new Date(view.at)),
    '',
    sections.join('\n\n'),
    '',
    ...(kinds ? [kinds] : []),
    forModel(LEGEND),
    ...(view.sessions.some((session) => session.agents.some((agent) => agent.stopped))
      ? [`${STOPPED_EMOJI} down · ⏸ paused`]
      : []),
  ].join('\n');
}

export function renderReportHeader(agent: AgentView): string {
  const emoji = agent.status === 'closed' ? '' : `${statusEmoji(agent.status)} `;
  const tag = runTag({ ...agent, context: null });
  return `${agent.name} ${kindTag(agent.abbr)} ${tag ? `${tag} ` : ''}${emoji}→ ${agent.gesture}`;
}

export function renderAgentListLine(row: AgentView, failure?: string, room?: RoomView): string {
  const { agent, text } = inRoom(row, room);
  const next = agent.planApproved ? agent.action : `→ ${agent.gesture}`;
  const action = agent.status === 'running' ? '' : ` ${next}`;
  const target = agent.target ? ` on ${agent.target}` : '';
  const blocked = agent.blockedOn
    ? ` blocked on ${agent.blockedOn}`
    : agent.blockedCause
      ? ` blocked by environment: ${agent.blockedCause}`
      : '';
  const beside = noteBeside(agent);
  const note = beside ? ` — ${beside}` : '';
  const wait = roomWait(agent);
  const held = wait ? ` [${wait}]` : '';
  const load = text ? ` [${text}]` : '';
  const job = agent.job === null ? '' : ` (job ${agent.job})`;
  const report = agent.reportPath ? ` (report: ${agent.reportPath})` : '';
  const sandbox = agent.sandbox ? ` (sandbox: ${agent.sandbox})` : '';
  const state = failure === undefined ? (stopText(agent) ?? agent.status) : `failed: ${failure}`;
  return `${agentMark(agent)} ${agent.name} ${agent.kind}${target} [${state}]${held}${load}${blocked}${action}${note}${report}${sandbox}${job}`;
}
