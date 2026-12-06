import type { NoteActivity } from '../notes.ts';
import type { TableItem } from '../table.ts';
import type { Turn } from '../turn.ts';
import {
  EMOJI,
  kindLegend,
  kindTag,
  LEGEND,
  MAIN_FAILED_EMOJI,
  MAIN_WAITING_EMOJI,
  MAIN_WORKING_EMOJI,
} from './model.ts';
import type { StatusLine, StatusView } from './view.ts';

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

export function renderAgentLine(line: StatusLine, nameWidth = 0): string {
  const head = `${line.emoji} ${kindTag(line.tag.abbr)} ${line.name}`;
  const action = line.action
    ? ` ${' '.repeat(Math.max(nameWidth - line.name.length, 0))} ${line.action}`
    : '';
  return line.note ? `${head}${action} — ${line.note}` : `${head}${action}`;
}

// Aligns the actions of one section, so the eye reads them as a column.
function nameWidth(lines: readonly StatusLine[]): number {
  return Math.max(0, ...lines.map((line) => line.name.length));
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

function plural(count: number, word: string): string {
  return `${count} ${word}${count > 1 ? 's' : ''}`;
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

export function renderSections(view: StatusView, options: RenderOptions = {}): string {
  const out: string[] = [];
  // Always shown, so the sections below never jump when a turn starts or ends.
  out.push(MAIN_HEADER, `  ${renderMainLine(view.table, view.turn)}`, '');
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
  return [view.time, '', renderSections(view, options), '', ...(kinds ? [kinds] : []), LEGEND].join(
    '\n',
  );
}
