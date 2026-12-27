import {
  type Carnet,
  CONTEXT_HINT_SUFFIX,
  workspaceLabel,
  JOB_HEADER_PATTERN,
  KIND_TAG_PATTERN,
  type KindInUse,
  kindLegend,
  LEGEND,
  MAIN_HEADER,
  MAIN_IDLE,
  renderSections,
  RUN_TAG_PATTERN,
  sessionTitle,
  WAITING_HEADER,
  formatClock,
  type Session,
  type SessionView,
  waitingRows,
} from '@rucher/core';
import { runningServer } from '@rucher/system';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { refreshStatusLine } from '../status-line.ts';
import { fitToRows, wrapLegend } from './fit.ts';
import { resolveSession } from '../session.ts';
import { isQuitKey, type Key } from './watch-keys.ts';

export interface StatusOptions {
  session?: string | undefined;
  all?: boolean | undefined;
  kind?: string | undefined;
  rows?: number | undefined;
}

const SECTION_HEADERS = new Set([MAIN_HEADER, WAITING_HEADER]);

const AGENT_LINE = new RegExp(`^ {2}(?:\\d+\\. )?\\S+ ${KIND_TAG_PATTERN.source} `);
const AGENT_RUN_TAG = new RegExp(
  `(${KIND_TAG_PATTERN.source} \\S+ )(${RUN_TAG_PATTERN.source})(?= |$)`,
);
const MAIN_RUN_TAG = new RegExp(`^${MAIN_HEADER} (${RUN_TAG_PATTERN.source})$`);

function truncate(line: string, columns: number): string {
  const chars = Array.from(line);
  return chars.length > columns ? `${chars.slice(0, Math.max(columns - 1, 1)).join('')}…` : line;
}

const SHORT_HINT = `${CONTEXT_HINT_SUFFIX.split(':')[0]}…`;

// The hint ends its line: what comes before it gives way first, unless that would hide the agent.
function cutBeforeHint(line: string, columns: number): { head: string; hint: string } {
  if (!line.endsWith(CONTEXT_HINT_SUFFIX)) return { head: truncate(line, columns), hint: '' };
  const head = line.slice(0, -CONTEXT_HINT_SUFFIX.length);
  const room = columns - Array.from(SHORT_HINT).length;
  const whole =
    Array.from(line).length <= columns || Array.from(head).length <= room || room < columns / 2;
  const cut = whole ? truncate(line, columns) : `${truncate(head, room)}${SHORT_HINT}`;
  const at = whole ? head.length : cut.length - SHORT_HINT.length;
  return { head: cut.slice(0, at), hint: cut.slice(at) };
}

function colorizeLine(line: string, io: Io): string {
  const colors = paint(io);
  if (line === LEGEND) return colors.dim(line);
  const cut = truncate(line, io.columns);
  if (SECTION_HEADERS.has(line) || JOB_HEADER_PATTERN.test(line)) return colors.bold(cut);
  const main = MAIN_RUN_TAG.exec(cut);
  if (main) return `${colors.bold(MAIN_HEADER)} ${colors.dim(main[1]!)}`;
  if (line.startsWith('  ⚠')) return colors.red(cut);
  if (line.startsWith('  ⚙️') || line.startsWith('  ⏸')) return colors.yellow(cut);
  if (line === '  nothing' || line === `  ${MAIN_IDLE}`) return colors.dim(cut);
  // Dimmed so the agent's name is the brightest word; a tag cut by truncation stays plain.
  if (!AGENT_LINE.test(cut)) return cut;
  const { head, hint } = cutBeforeHint(line, io.columns);
  const colored = head
    .replace(AGENT_RUN_TAG, (_match, before: string, run: string) => `${before}${colors.dim(run)}`)
    .replace(KIND_TAG_PATTERN, (tag) => colors.dim(tag));
  return hint ? `${colored}${colors.dim(hint)}` : colored;
}

export function colorizeStatus(text: string, io: Io): string {
  const [time = '', ...rest] = text.split('\n');
  return [paint(io).dim(time), ...rest.map((line) => colorizeLine(line, io))].join('\n');
}

type Named = Pick<Session, 'id' | 'name' | 'interface'>;

function sessionLabel(carnet: Carnet, session: Session, columns: number): string {
  const name = sessionTitle(session);
  // The name identifies the pane: only the workspace gives way to a narrow terminal.
  const room = columns - Array.from(name).length - 3;
  return room > 1 ? `${name} · ${truncate(workspaceLabel(carnet.workspace), room)}` : name;
}

function sessionHeader(session: Named, io: Io): string {
  return paint(io).cyan(truncate(sessionTitle(session), io.columns));
}

function sessionLines(carnet: Carnet, view: SessionView, io: Io, kind?: string): string[] {
  if (view.age === 'archived') return [paint(io).dim('  archived, see rucher sessions --all')];
  const waiting = waitingRows(carnet, view, kind);
  return renderSections(view, { runTags: true, contextHints: true, waiting })
    .split('\n')
    .map((line) => colorizeLine(line, io));
}

function sessionBlock(carnet: Carnet, view: SessionView, io: Io, kind?: string): string {
  return [sessionHeader(view, io), ...sessionLines(carnet, view, io, kind)].join('\n');
}

const CUT_ORDER = [JOB_HEADER_PATTERN, WAITING_HEADER];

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
    cutOrder: readonly (string | RegExp)[];
    kinds: readonly KindInUse[];
  },
): string {
  if (rows === undefined) {
    return [...parts.head, ...parts.body, '', ...legendLines(io, false, parts.kinds)].join('\n');
  }
  const colors = paint(io);
  return fitToRows({
    head: parts.head,
    body: parts.body,
    bottom: legendLines(io, true, parts.kinds),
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
  rows?: number,
): string {
  const colors = paint(io);
  const status = carnet.status.view({ session: session.id, kind });
  const view = status.sessions[0]!;
  const time = formatClock(new Date(status.at));
  const separator = ' - ';
  const label = sessionLabel(carnet, session, io.columns - time.length - separator.length);
  const title = `${colors.dim(time)}${separator}${colors.cyan(label)}`;
  return layout(io, rows, {
    head: [title, ''],
    body: sessionLines(carnet, view, io, kind),
    cutOrder: CUT_ORDER,
    kinds: status.kinds,
  });
}

export function renderStatusView(carnet: Carnet, io: Io, options: StatusOptions): string {
  carnet.serverGone = !runningServer(io.env);
  const all = options.all ? carnet.status.view({ all: true, kind: options.kind }) : undefined;
  if (!all || all.sessions.length === 0) {
    return singleView(
      carnet,
      resolveSession(carnet, options.session),
      io,
      options.kind,
      options.rows,
    );
  }
  const time = formatClock(new Date(all.at));
  const blocks = all.sessions.map((view) => sessionBlock(carnet, view, io, options.kind));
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

const CLEAR = '\x1b[H\x1b[2J';
const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';

export function statusWatch(carnet: Carnet, io: Io, options: WatchOptions): Promise<void> {
  return new Promise((resolve) => {
    let last = '';
    let painted = { seq: -1, minute: '', served: false };
    const moment = () => {
      let seq = Number.NaN;
      try {
        seq = carnet.changes.lastSeq();
      } catch {
        // NaN never equals itself: a failing read repaints on every tick.
      }
      return { seq, minute: formatClock(carnet.now()), served: !!runningServer(io.env) };
    };
    const repaint = () => {
      painted = moment();
      let text: string;
      try {
        text = renderStatusView(carnet, io, { ...options, rows: io.rows });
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
    // A tick repaints only when Carnet changed or the clock turned.
    const timer = setInterval(() => {
      sweep();
      const now = moment();
      if (
        now.seq !== painted.seq ||
        now.minute !== painted.minute ||
        now.served !== painted.served
      ) {
        repaint();
      }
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
      if (isQuitKey(key)) stop();
    });
    options.signal?.addEventListener('abort', stop, { once: true });
    io.stdout(HIDE_CURSOR);
    repaint();
  });
}
