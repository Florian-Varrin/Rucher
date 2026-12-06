import {
  type Carnet,
  workspaceLabel,
  BLOCKED_HEADER,
  KIND_TAG_PATTERN,
  type KindInUse,
  kindLegend,
  LEGEND,
  MAIN_HEADER,
  MAIN_IDLE,
  NOTES_HEADER,
  type NotesMode,
  SIMILAR_PREFIX,
  renderSections,
  formatClock,
  type Session,
  type SessionView,
} from '@rucher/carnet';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { pluginLagNotice } from '../plugin.ts';
import { refreshStatusLine } from '../status-line.ts';
import { fitToRows, wrapLegend } from './fit.ts';
import { resolveSession } from '../session.ts';
import { INITIAL_WATCH_STATE, type Key, pressKey, type WatchState } from './watch-keys.ts';

export interface StatusOptions {
  session?: string | undefined;
  all?: boolean | undefined;
  kind?: string | undefined;
  interaction?: WatchState | undefined;
  rows?: number | undefined;
}

const SECTION_HEADERS = new Set([
  MAIN_HEADER,
  'Waiting on you',
  BLOCKED_HEADER,
  'Running',
  NOTES_HEADER,
]);

const AGENT_LINE = new RegExp(`^ {2}(?:\\d+\\. )?\\S+ ${KIND_TAG_PATTERN.source} `);

function truncate(line: string, columns: number): string {
  const chars = Array.from(line);
  return chars.length > columns ? `${chars.slice(0, Math.max(columns - 1, 1)).join('')}…` : line;
}

function colorizeLine(line: string, io: Io): string {
  const colors = paint(io);
  if (line === LEGEND) return colors.dim(line);
  const cut = truncate(line, io.columns);
  if (SECTION_HEADERS.has(line)) return colors.bold(cut);
  if (line.startsWith('  ⚠')) return colors.red(cut);
  if (line.startsWith('  ⚙️') || line.startsWith('  ⏸')) return colors.yellow(cut);
  if (line === '  nothing' || line === `  ${MAIN_IDLE}`) return colors.dim(cut);
  if (cut.startsWith(`${NOTES_HEADER}  `)) {
    return `${colors.bold(NOTES_HEADER)}${cut.slice(NOTES_HEADER.length)}`;
  }
  const marker = /^ {2}\+ #\d+ +\S+ {2}(similar to [^·]*·)/.exec(cut);
  if (marker?.[1]) {
    const start = cut.indexOf(SIMILAR_PREFIX);
    const end = start + marker[1].length;
    return `${cut.slice(0, start)}${colors.yellow(cut.slice(start, end))}${cut.slice(end)}`;
  }
  // Dimmed so the agent's name is the brightest word; a tag cut by truncation stays plain.
  if (AGENT_LINE.test(cut)) return cut.replace(KIND_TAG_PATTERN, (tag) => colors.dim(tag));
  return cut;
}

export function colorizeStatus(text: string, io: Io): string {
  const [time = '', ...rest] = text.split('\n');
  return [paint(io).dim(time), ...rest.map((line) => colorizeLine(line, io))].join('\n');
}

type Named = Pick<Session, 'id' | 'name'>;

function sessionName(session: Named): string {
  return session.name ?? session.id.slice(0, 8);
}

function sessionLabel(carnet: Carnet, session: Session, columns: number): string {
  const name = sessionName(session);
  // The name identifies the pane: only the workspace gives way to a narrow terminal.
  const room = columns - Array.from(name).length - 3;
  return room > 1 ? `${name} · ${truncate(workspaceLabel(carnet.workspace), room)}` : name;
}

function sessionHeader(session: Named, io: Io): string {
  return paint(io).cyan(truncate(sessionName(session), io.columns));
}

function sessionLines(view: SessionView, io: Io, notes: NotesMode = 'full'): string[] {
  if (view.status === 'archived') return [paint(io).dim('  archived, see rucher sessions --all')];
  return renderSections(view, { notes })
    .split('\n')
    .map((line) => colorizeLine(line, io));
}

export const SELECTED_MARK = '›';
export const KEYS_HINT = 'n fold · ↑↓ select · enter detail · d drop · q quit';

function noteDetailLines(carnet: Carnet, id: number): string[] {
  const note = carnet.notes.show(id);
  const lines = [`    ${note.text}`];
  if (note.repos.length > 0) lines.push(`    repos: ${note.repos.join(', ')}`);
  const status = note.droppedAt ? `dropped: ${note.droppedReason ?? ''}` : 'active';
  lines.push(`    ${status} · weight ${note.weight.toFixed(2)} · ${note.citationCount} cited`);
  for (const citation of note.citations)
    lines.push(`    ★ ${citation.at.slice(0, 10)}  ${citation.why}`);
  return lines;
}

function interactiveLines(carnet: Carnet, view: SessionView, io: Io, state: WatchState): string[] {
  if (!state.notesOpen || view.status === 'archived') return sessionLines(view, io);
  const colors = paint(io);
  const raw = renderSections(view, { notes: 'expanded' }).split('\n');
  const header = raw.indexOf(NOTES_HEADER);
  const selected = Math.min(state.selected, view.notes.length - 1);
  return raw.flatMap((line, index) => {
    const position = index - header - 1;
    if (header === -1 || position !== selected) return [colorizeLine(line, io)];
    const marked = colors.cyan(truncate(`${SELECTED_MARK}${line.slice(1)}`, io.columns));
    const note = view.notes[selected];
    if (!state.detail || !note) return [marked];
    return [
      marked,
      ...noteDetailLines(carnet, note.note).map((detail) => truncate(detail, io.columns)),
    ];
  });
}

function footerLine(view: SessionView, io: Io, state: WatchState | undefined): string | null {
  if (!state) return null;
  const colors = paint(io);
  if (state.reason !== null) {
    const note = view.notes[Math.min(state.selected, view.notes.length - 1)];
    return colors.yellow(`drop #${note?.note ?? '?'}, reason: ${state.reason}`);
  }
  if (state.message) return colors.red(state.message);
  return state.notesOpen ? colors.dim(KEYS_HINT) : null;
}

function sessionBlock(view: SessionView, io: Io): string {
  return [sessionHeader(view, io), ...sessionLines(view, io, 'summary')].join('\n');
}

const CUT_ORDER = ['Notes', 'Running', 'Waiting on agents', 'Waiting on you'];
// Browsing notes keeps them on screen: the other sections give way first.
const NOTES_OPEN_CUT_ORDER = ['Running', 'Waiting on agents', 'Waiting on you', 'Notes'];

function legendLines(io: Io, fit: boolean, kinds: readonly KindInUse[]): string[] {
  const colors = paint(io);
  const legend = fit ? wrapLegend(LEGEND, io.columns) : [LEGEND];
  const kindLine = kindLegend(kinds);
  return [
    ...(kindLine ? [colors.dim(truncate(kindLine, io.columns))] : []),
    ...legend.map((line) => colors.dim(line)),
  ];
}

function layout(
  io: Io,
  rows: number | undefined,
  parts: {
    head: string[];
    body: string[];
    footer: string[];
    cutOrder: readonly string[];
    kinds: readonly KindInUse[];
  },
): string {
  if (rows === undefined) {
    return [
      ...parts.head,
      ...parts.body,
      '',
      ...parts.footer,
      ...legendLines(io, false, parts.kinds),
    ].join('\n');
  }
  const colors = paint(io);
  return fitToRows({
    head: parts.head,
    body: parts.body,
    bottom: [...parts.footer, ...legendLines(io, true, parts.kinds)],
    rows,
    cutOrder: parts.cutOrder,
    more: (count) => colors.dim(`  … ${count} more`),
  }).join('\n');
}

function singleView(
  carnet: Carnet,
  session: Session,
  io: Io,
  kind: string | undefined,
  state?: WatchState,
  rows?: number,
): string {
  const colors = paint(io);
  const status = carnet.status.view({ session: session.id, kind });
  const view = status.sessions[0]!;
  const time = formatClock(new Date(status.at));
  const separator = ' - ';
  const label = sessionLabel(carnet, session, io.columns - time.length - separator.length);
  const title = `${colors.dim(time)}${separator}${colors.cyan(label)}`;
  const body = state ? interactiveLines(carnet, view, io, state) : sessionLines(view, io);
  const footer = footerLine(view, io, state);
  const lag = pluginLagNotice(session.pluginVersion);
  return layout(io, rows, {
    head: [title, ...(lag ? [colors.yellow(truncate(lag, io.columns))] : []), ''],
    body,
    footer: footer ? [footer] : [],
    cutOrder: state?.notesOpen ? NOTES_OPEN_CUT_ORDER : CUT_ORDER,
    kinds: status.kinds,
  });
}

export function renderStatusView(carnet: Carnet, io: Io, options: StatusOptions): string {
  const all = options.all ? carnet.status.view({ all: true, kind: options.kind }) : undefined;
  if (!all || all.sessions.length === 0) {
    return singleView(
      carnet,
      resolveSession(carnet, options.session),
      io,
      options.kind,
      options.interaction,
      options.rows,
    );
  }
  const time = formatClock(new Date(all.at));
  const blocks = all.sessions.map((view) => sessionBlock(view, io));
  const colors = paint(io);
  const separator = ' - ';
  const workspace = truncate(
    workspaceLabel(carnet.workspace),
    io.columns - time.length - separator.length,
  );
  const title = `${colors.dim(time)}${separator}${colors.cyan(workspace)}`;
  return layout(io, options.rows, {
    head: [title, ''],
    body: blocks.join('\n\n').split('\n'),
    footer: [],
    cutOrder: [],
    kinds: all.kinds,
  });
}

export function statusOnce(carnet: Carnet, io: Io, options: StatusOptions): void {
  io.stdout(`${renderStatusView(carnet, io, options)}\n`);
}

export interface KeySource {
  onKey: (listener: (key: Key) => void) => void;
  close: () => void;
}

export interface WatchOptions extends StatusOptions {
  intervalMilliseconds: number;
  signal?: AbortSignal;
  keys?: KeySource | undefined;
  onResize?: ((listener: () => void) => () => void) | undefined;
}

function dropSelected(carnet: Carnet, options: WatchOptions, index: number, reason: string) {
  const session = resolveSession(carnet, options.session);
  const item = carnet.notes.activity(session.id)[index];
  if (!item) return 'no note selected';
  try {
    carnet.notes.drop(item.note, { reason, session: session.id });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function noteCount(carnet: Carnet, options: WatchOptions): number {
  try {
    return carnet.notes.activity(resolveSession(carnet, options.session).id).length;
  } catch {
    return 0;
  }
}

const CLEAR = '\x1b[H\x1b[2J';
const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';

export function statusWatch(carnet: Carnet, io: Io, options: WatchOptions): Promise<void> {
  return new Promise((resolve) => {
    let last = '';
    let painted = { seq: -1, minute: '' };
    const interactive = options.keys !== undefined && !options.all;
    let state = INITIAL_WATCH_STATE;
    const moment = () => {
      let seq = Number.NaN;
      try {
        seq = carnet.changes.lastSeq();
      } catch {
        // NaN never equals itself: a failing read repaints on every tick.
      }
      return { seq, minute: formatClock(carnet.now()) };
    };
    const repaint = () => {
      painted = moment();
      let text: string;
      try {
        text = renderStatusView(carnet, io, {
          ...options,
          interaction: interactive ? state : undefined,
          rows: io.rows,
        });
      } catch (error) {
        text = paint(io).dim(error instanceof Error ? error.message : String(error));
      }
      if (text === last) return;
      last = text;
      // A full-height frame ends on its last row: a trailing newline would scroll the top line away.
      io.stdout(`${CLEAR}${text}${io.rows === undefined ? '\n' : ''}`);
    };
    const sweep = () => {
      try {
        const published = carnet.agents.sweepOverdue();
        for (const session of new Set(published.map((agent) => agent.session))) {
          refreshStatusLine(carnet, session, io.env);
        }
      } catch {
        return;
      }
    };
    // A tick repaints only when Carnet changed or the clock turned, and never while a reason is
    // typed, so the prompt line stays put.
    const timer = setInterval(() => {
      sweep();
      if (state.reason !== null) return;
      const now = moment();
      if (now.seq !== painted.seq || now.minute !== painted.minute) repaint();
    }, options.intervalMilliseconds);
    const offResize = options.onResize?.(repaint);
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      offResize?.();
      options.keys?.close();
      io.stdout(SHOW_CURSOR);
      resolve();
    };
    options.keys?.onKey((key) => {
      const result = pressKey(state, key, interactive ? noteCount(carnet, options) : 0);
      state = result.state;
      if (result.action?.type === 'quit') return stop();
      if (result.action?.type === 'drop') {
        state = {
          ...state,
          message: dropSelected(carnet, options, result.action.index, result.action.reason),
        };
      }
      repaint();
    });
    options.signal?.addEventListener('abort', stop, { once: true });
    io.stdout(HIDE_CURSOR);
    repaint();
  });
}
