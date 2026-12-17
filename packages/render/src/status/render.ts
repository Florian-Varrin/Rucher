import { DEFAULT_INTERFACE } from '@rucher/protocol';
import type { NoteActivity } from '@rucher/carnet';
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
  MAIN_WORKING_EMOJI,
} from './symbols.ts';
import type { AgentView, SessionView, StatusView } from '@rucher/carnet';

// The interface shows only when it is not the default one.
export function sessionTitle(session: Pick<SessionView, 'id' | 'name' | 'interface'>): string {
  const name = session.name ?? session.id.slice(0, 8);
  return session.interface === DEFAULT_INTERFACE ? name : `${name} [${session.interface}]`;
}

export const MAIN_HEADER = 'Main';
export const MAIN_WORKING_SUFFIX = '(main working)';
export const BLOCKED_HEADER = 'Waiting on agents';
export const MAIN_WAITING_SUFFIX = '(waiting on you)';
export const MAIN_FAILED_SUFFIX = '(turn failed)';

export function renderTableLine(item: TableItem): string {
  return `${EMOJI[item.status ?? 'discussing']} ${item.text}`;
}

const TURN_MARKS = {
  working: { emoji: MAIN_WORKING_EMOJI, suffix: MAIN_WORKING_SUFFIX, alone: 'main working' },
  waiting: { emoji: MAIN_WAITING_EMOJI, suffix: MAIN_WAITING_SUFFIX, alone: 'waiting on you' },
  failed: { emoji: MAIN_FAILED_EMOJI, suffix: MAIN_FAILED_SUFFIX, alone: 'turn failed' },
} as const;

export const MAIN_IDLE = 'idle';

export function renderMainLine(item: TableItem | null, turn: Turn | null): string {
  if (!turn) return item ? renderTableLine(item) : MAIN_IDLE;
  const mark = TURN_MARKS[turn];
  return item ? `${mark.emoji} ${item.text} ${mark.suffix}` : `${mark.emoji} ${mark.alone}`;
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

function actionDetail(agent: AgentView): string | null {
  const { questions = 0, findings } = agent.detail;
  if (agent.action === 'validate' || agent.action === 'answer') {
    if (questions > 0) return plural(questions, 'question');
    // Questions asked only in the report prose have no count to show.
    return agent.status === 'answer' ? 'questions' : 'plan';
  }
  if (agent.action !== 'triage') return null;
  const pending = findings?.pending ?? 0;
  const deferred = findings?.deferred ?? 0;
  const blocking = findings?.blocking ?? 0;
  const onlyDeferred = deferred > 0 && deferred === pending;
  const parts = [
    onlyDeferred ? `${deferred} deferred` : null,
    !onlyDeferred && pending > 0 ? plural(pending, 'finding') : null,
    blocking > 0 ? `(${blocking} blocking)` : null,
    agent.target ? `→ ${agent.target}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : null;
}

/** What the human does next on a waiting agent, what a blocked one waits on, what a running one is. */
export function agentAction(agent: AgentView): string | null {
  if (agent.blocked) return `→ ${agent.blockedOn}`;
  if (agent.status === 'running') {
    return agent.promotedFrom ? `promoted from ${agent.promotedFrom}` : null;
  }
  const detail = actionDetail(agent);
  return detail ? `${agent.action} · ${detail}` : agent.action;
}

export function renderAgentLine(
  agent: AgentView,
  nameWidth = 0,
  text: string | null = agentAction(agent),
): string {
  const head = `${statusEmoji(agent.status)} ${kindTag(agent.abbr)} ${agent.name}`;
  const action = text ? ` ${' '.repeat(Math.max(nameWidth - agent.name.length, 0))} ${text}` : '';
  return agent.note ? `${head}${action} — ${agent.note}` : `${head}${action}`;
}

// Aligns the actions of one section, so the eye reads them as a column.
function nameWidth(agents: readonly AgentView[]): number {
  return Math.max(0, ...agents.map((agent) => agent.name.length));
}

export const NOTES_HEADER = 'Notes';
export const NOTES_FOLD_LINES = 5;
const ACTIVITY_MARK = { added: '+', cited: '★', dropped: '−' } as const;
const LABEL_WIDTH = 'dead_end'.length;
export const SIMILAR_PREFIX = 'similar to ';

export type NotesMode = 'full' | 'summary' | 'expanded';

export interface RenderOptions {
  notes?: NotesMode | undefined;
}

export function renderNotesSummary(notes: NoteActivity[]): string {
  const count = (activity: NoteActivity['activity']) =>
    notes.filter((item) => item.activity === activity).length;
  const duplicates = notes.filter(
    (item) => item.activity === 'added' && item.similarNotes.length > 0,
  ).length;
  const parts = [
    count('added') && `${count('added')} added`,
    count('cited') && `${count('cited')} cited`,
    count('dropped') && `${count('dropped')} dropped`,
    duplicates && plural(duplicates, 'possible duplicate'),
  ].filter(Boolean);
  return `${NOTES_HEADER}  ${parts.join(' · ')}`;
}

export function renderNoteLine(item: NoteActivity, idWidth: number): string {
  const id = `#${item.note}`.padEnd(idWidth);
  const label = (item.activity === 'added' ? item.kind : item.activity).padEnd(LABEL_WIDTH);
  let text = item.text;
  // Before the text, so a narrow terminal cuts the note rather than the duplicate warning.
  if (item.activity === 'added' && item.similarNotes.length > 0) {
    text = `${SIMILAR_PREFIX}${item.similarNotes.map((note) => `#${note}`).join(', ')} · ${text}`;
  }
  if (item.activity === 'dropped' && item.replacedBy !== null)
    text = `replaced by #${item.replacedBy}`;
  return `${ACTIVITY_MARK[item.activity]} ${id}  ${label}  ${text}`;
}

export function renderNotes(notes: NoteActivity[], mode: NotesMode = 'full'): string[] {
  if (notes.length === 0) return [];
  if (mode === 'summary' || (mode === 'full' && notes.length > NOTES_FOLD_LINES)) {
    return [renderNotesSummary(notes)];
  }
  const idWidth = Math.max(...notes.map((item) => `#${item.note}`.length));
  return [NOTES_HEADER, ...notes.map((item) => `  ${renderNoteLine(item, idWidth)}`)];
}

export function renderSections(view: SessionView, options: RenderOptions = {}): string {
  const out: string[] = [];
  // Always shown, so the sections below never jump when a turn starts or ends.
  out.push(MAIN_HEADER, `  ${renderMainLine(view.main, view.turn)}`, '');
  out.push('Waiting on you');
  if (view.waiting.length === 0) out.push('  nothing');
  const waitingWidth = nameWidth(view.waiting);
  view.waiting.forEach((line, index) => {
    out.push(`  ${index + 1}.${line.pinned ? '📌' : ''} ${renderAgentLine(line, waitingWidth)}`);
  });
  if (view.blocked.length > 0) {
    out.push('', BLOCKED_HEADER);
    const blockedWidth = nameWidth(view.blocked);
    for (const line of view.blocked) out.push(`  ${renderAgentLine(line, blockedWidth)}`);
  }
  out.push('', 'Running');
  if (view.running.length === 0) out.push('  nothing');
  const runningWidth = nameWidth(view.running);
  for (const line of view.running) out.push(`  ${renderAgentLine(line, runningWidth)}`);
  const notes = renderNotes(view.notes, options.notes);
  if (notes.length > 0) out.push('', ...notes);
  return out.join('\n');
}

export function renderStatus(view: StatusView, options?: RenderOptions): string {
  const kinds = kindLegend(view.kinds);
  const sections = view.sessions.map((session) => renderSections(session, options));
  return [
    formatClock(new Date(view.at)),
    '',
    sections.join('\n\n'),
    '',
    ...(kinds ? [kinds] : []),
    LEGEND,
  ].join('\n');
}

export function renderReportHeader(agent: AgentView): string {
  const emoji = agent.status === 'closed' ? '' : `${statusEmoji(agent.status)} `;
  return `${agent.name} ${kindTag(agent.abbr)} ${emoji}→ ${agent.gesture}`;
}

export function renderAgentListLine(agent: AgentView): string {
  const action = agent.status === 'running' ? '' : ` → ${agent.gesture}`;
  const target = agent.target ? ` on ${agent.target}` : '';
  const blocked = agent.blockedOn ? ` blocked on ${agent.blockedOn}` : '';
  const note = agent.note ? ` — ${agent.note}` : '';
  const report = agent.reportPath ? ` (report: ${agent.reportPath})` : '';
  const sandbox = agent.sandbox ? ` (sandbox: ${agent.sandbox})` : '';
  return `${statusEmoji(agent.status)} ${agent.name} ${agent.kind}${target} [${agent.status}]${blocked}${action}${note}${report}${sandbox}`;
}
