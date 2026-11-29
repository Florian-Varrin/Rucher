import type { NoteActivity } from '../notes.ts';
import type { TableItem } from '../table.ts';
import type { Turn } from '../turn.ts';
import {
  EMOJI,
  LEGEND,
  MAIN_FAILED_EMOJI,
  MAIN_WAITING_EMOJI,
  MAIN_WORKING_EMOJI,
} from './model.ts';
import type { StatusLine, StatusView } from './view.ts';

export const MAIN_HEADER = 'Main';
export const MAIN_WORKING_SUFFIX = '(main working)';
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

export function renderMainLine(item: TableItem | null, turn: Turn | null): string | null {
  if (!turn) return item ? renderTableLine(item) : null;
  const mark = TURN_MARKS[turn];
  return item ? `${mark.emoji} ${item.text} ${mark.suffix}` : `${mark.emoji} ${mark.alone}`;
}

export function renderAgentLine(line: StatusLine): string {
  return line.note ? `${line.emoji} ${line.name} — ${line.note}` : `${line.emoji} ${line.name}`;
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
  const main = renderMainLine(view.table, view.turn);
  if (main) out.push(MAIN_HEADER, `  ${main}`, '');
  out.push('Waiting on you');
  if (view.waiting.length === 0) out.push('  nothing');
  view.waiting.forEach((line, index) => {
    out.push(`  ${index + 1}. ${renderAgentLine(line)}`);
  });
  out.push('', 'Running');
  if (view.running.length === 0) out.push('  nothing');
  for (const line of view.running) out.push(`  ${renderAgentLine(line)}`);
  const notes = renderNotes(view.notes, options.notes);
  if (notes.length > 0) out.push('', ...notes);
  return out.join('\n');
}

export function renderStatus(view: StatusView, options?: RenderOptions): string {
  return [view.time, '', renderSections(view, options), '', LEGEND].join('\n');
}
