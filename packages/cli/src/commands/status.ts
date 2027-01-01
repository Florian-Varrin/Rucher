import {
  type Carnet,
  commandLines,
  COMMANDS_HEADER,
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
import type { Client, RoomView } from '@rucher/protocol';
import { runningServer } from '@rucher/system';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { refreshStatusLine } from '../status-line.ts';
import { fitToRows, wrapLegend } from './fit.ts';
import { resolveSession } from '../session.ts';
import { isQuitKey, type Key } from './watch-keys.ts';
import { askServer } from './server.ts';

export interface StatusOptions {
  session?: string | undefined;
  all?: boolean | undefined;
  kind?: string | undefined;
  rows?: number | undefined;
}

const ASK_WAIT_MS = 1_000;

// A permission, or a question asked during a turn: only the server that runs the session holds it.
interface Asked {
  permission: boolean;
  agent: string | null;
  title: string;
}

// By session id.
type Asks = ReadonlyMap<string, readonly Asked[]>;

// What only the server knows.
interface Told {
  asks: Asks;
  room?: RoomView | undefined;
}

const NOTHING_TOLD: Told = { asks: new Map() };

const SECTION_HEADERS = new Set([MAIN_HEADER, WAITING_HEADER, COMMANDS_HEADER]);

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
  const marked = ['  ⚙️', '  ❓', '  🔐'].some((mark) => line.startsWith(mark));
  // An agent with a question starts like a main that asks one.
  if (marked && !AGENT_LINE.test(line)) return colors.yellow(cut);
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

function sessionLines(
  carnet: Carnet,
  view: SessionView,
  io: Io,
  kind: string | undefined,
  told: Told,
): string[] {
  if (view.age === 'archived') return [paint(io).dim('  archived, see rucher sessions --all')];
  const asked = (told.asks.get(view.id) ?? []).filter(
    ({ agent }) => !kind || view.agents.some((shown) => shown.name === agent),
  );
  const waiting = [...asked.map(({ title }) => title), ...waitingRows(carnet, view, kind)];
  return renderSections(view, {
    runTags: true,
    contextHints: true,
    waiting,
    room: told.room,
    // The main's own, not an agent's.
    permission: asked.some((ask) => ask.permission && ask.agent === null),
  })
    .split('\n')
    .map((line) => colorizeLine(line, io));
}

function sessionBlock(
  carnet: Carnet,
  view: SessionView,
  io: Io,
  kind: string | undefined,
  told: Told,
): string {
  return [sessionHeader(view, io), ...sessionLines(carnet, view, io, kind, told)].join('\n');
}

const CUT_ORDER = [JOB_HEADER_PATTERN, WAITING_HEADER, COMMANDS_HEADER];

function roomHead(io: Io, room: RoomView | undefined): string[] {
  return room ? [paint(io).dim(truncate(`Room: ${room.text}`, io.columns))] : [];
}

// Those of every session: they hold points of the same room.
function commandsBlock(carnet: Carnet, io: Io, { room }: Told, session?: string): string[] {
  const lines = commandLines(room?.commands ?? [], carnet.now(), session);
  return lines.length > 0 ? ['', ...lines.map((line) => colorizeLine(line, io))] : [];
}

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
  rows: number | undefined,
  told: Told,
): string {
  const colors = paint(io);
  const status = carnet.status.view({ session: session.id, kind, overlays: overlaysOf(told.asks) });
  const view = status.sessions[0]!;
  const time = formatClock(new Date(status.at));
  const separator = ' - ';
  const label = sessionLabel(carnet, session, io.columns - time.length - separator.length);
  const title = `${colors.dim(time)}${separator}${colors.cyan(label)}`;
  return layout(io, rows, {
    head: [title, ...roomHead(io, told.room), ''],
    body: [
      ...sessionLines(carnet, view, io, kind, told),
      ...commandsBlock(carnet, io, told, session.id),
    ],
    cutOrder: CUT_ORDER,
    kinds: status.kinds,
  });
}

function overlaysOf(asks: Asks) {
  return new Map([...asks.keys()].map((id) => [id, { permissionPending: true }]));
}

// The sessions shown that a running server holds.
function servedSessions(carnet: Carnet, io: Io, options: StatusOptions): string[] {
  if (!runningServer(io.env)) return [];
  const rows = options.all
    ? carnet.sessions.list({ includeTemp: true })
    : [resolveSession(carnet, options.session)];
  return rows
    .filter((row) => row.mode === 'server' && row.attachedTo?.kind === 'server')
    .map((row) => row.id);
}

async function toldBy(client: Client, sessions: readonly string[]): Promise<Told> {
  const reading = Promise.all(
    sessions.map(async (session) => {
      const { items } = await client.request('pending.list', { session });
      const asked = items
        .filter((item) => item.type === 'permission' || item.type === 'session-question')
        .map(({ type, agent, title }) => ({ permission: type === 'permission', agent, title }));
      return [session, asked] as const;
    }),
  );
  const [lists, { room }] = await Promise.all([reading, client.request('server.status', {})]);
  return { asks: new Map(lists.filter(([, asked]) => asked.length > 0)), room };
}

const written = ({ asks, room }: Told) => JSON.stringify([[...asks], room]);

// A server that does not answer leaves what Carnet holds.
function asker(io: Io) {
  let client: Client | undefined;
  const close = () => {
    client?.close();
    client = undefined;
  };
  const ask = async (sessions: readonly string[]): Promise<Told> => {
    // A connected client keeps an idle server from stopping.
    if (sessions.length === 0) {
      close();
      return NOTHING_TOLD;
    }
    try {
      client ??= await askServer(io, ASK_WAIT_MS);
      return await toldBy(client, sessions);
    } catch {
      close();
      return NOTHING_TOLD;
    }
  };
  return { ask, close };
}

export function renderStatusView(
  carnet: Carnet,
  io: Io,
  options: StatusOptions,
  told: Told = NOTHING_TOLD,
): string {
  carnet.serverGone = !runningServer(io.env);
  const all = options.all
    ? carnet.status.view({ all: true, kind: options.kind, overlays: overlaysOf(told.asks) })
    : undefined;
  if (!all || all.sessions.length === 0) {
    return singleView(
      carnet,
      resolveSession(carnet, options.session),
      io,
      options.kind,
      options.rows,
      told,
    );
  }
  const time = formatClock(new Date(all.at));
  const blocks = all.sessions.map((view) => sessionBlock(carnet, view, io, options.kind, told));
  const colors = paint(io);
  const separator = ' - ';
  const workspace = truncate(
    workspaceLabel(carnet.workspace),
    io.columns - time.length - separator.length,
  );
  const title = `${colors.dim(time)}${separator}${colors.cyan(workspace)}`;
  return layout(io, options.rows, {
    head: [title, ...roomHead(io, told.room), ''],
    body: [...blocks.join('\n\n').split('\n'), ...commandsBlock(carnet, io, told)],
    cutOrder: [],
    kinds: all.kinds,
  });
}

export async function statusOnce(carnet: Carnet, io: Io, options: StatusOptions): Promise<void> {
  const server = asker(io);
  const told = await server.ask(servedSessions(carnet, io, options));
  server.close();
  io.stdout(`${renderStatusView(carnet, io, options, told)}\n`);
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
    const server = asker(io);
    let told = NOTHING_TOLD;
    let asking = false;
    let stopped = false;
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
        text = renderStatusView(carnet, io, { ...options, rows: io.rows }, told);
      } catch (error) {
        text = paint(io).dim(error instanceof Error ? error.message : String(error));
      }
      if (text === last) return;
      last = text;
      // A full-height frame ends on its last row: a trailing newline would scroll the top line away.
      io.stdout(`${CLEAR}${text}${io.rows === undefined ? '\n' : ''}`);
    };
    // Nothing in Carnet says that the server's asks changed.
    const poll = async () => {
      if (asking) return;
      asking = true;
      try {
        const next = await server.ask(servedSessions(carnet, io, options));
        if (stopped) server.close();
        else if (written(next) !== written(told)) {
          told = next;
          repaint();
        }
      } catch {
        // The repaint says why Carnet cannot be read.
      } finally {
        asking = false;
      }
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
      void poll();
    }, options.intervalMilliseconds);
    const offResize = options.onResize?.(repaint);
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      offResize?.();
      server.close();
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
    void poll();
  });
}
