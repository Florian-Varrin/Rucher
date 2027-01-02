import type {
  Mode,
  PendingEntry,
  PendingItem,
  SessionActivity,
  SessionAge,
  SessionCan,
  SessionHolder,
} from '@rucher/protocol';
import { later } from '../chat/seen.ts';
import type { SessionView } from '../desk/status.ts';
import type { DeskState } from '../desk/store.ts';
import {
  type EarlyState,
  earlyValue,
  earlyWords,
  hasLeft,
  sessionSubject,
  type SessionChange,
} from '../desk/early.ts';
import { entriesOf } from '../desk/jobs.ts';
import { computed, type ComputedRef, isReactive } from 'vue';

export interface TreeSession {
  id: string;
  name: string;
  title: string;
  mode: Mode;
  served: boolean;
  can: SessionCan;
  // Null when the server does not say.
  holder: SessionHolder | null;
  activity: SessionActivity;
  age: SessionAge;
  archivedAt: string | null;
  temp: boolean;
  pinned: boolean;
  lastActiveAt: string | null;
  // How many items wait on the supervisor, as the server counts them.
  waiting: number;
  // Its last item is on its way: what it does now is not known before the next read.
  settling?: true;
  // What a change on its way says of the row.
  saying?: string;
  // Hidden, as far as the gesture goes: it has no row unless selected.
  left?: true;
  // What waits, in the server's order.
  pending: PendingItem[];
  // What agents that ask nothing still take.
  aside?: PendingItem[];
  // What the list counts, one per gesture.
  entries: PendingEntry[];
  view: SessionView | null;
}

export interface TreeWorkspace {
  name: string;
  sessions: TreeSession[];
}

function waitingList({ pending, entries }: Pick<SessionView, 'pending' | 'entries'>) {
  return { pending, entries: entriesOf(pending, entries) };
}

type Listed = Pick<DeskState, 'snapshot' | 'sessions'> &
  Partial<Pick<DeskState, 'unviewed' | 'unviewedEntries' | 'early'>>;

const trees = new WeakMap<Listed, ComputedRef<TreeWorkspace[]>>();

// Read by many parts at each change: built once for a state that says when it changes.
export function treeOf(state: Listed): TreeWorkspace[] {
  if (!isReactive(state)) return buildTree(state);
  let tree = trees.get(state);
  if (!tree) trees.set(state, (tree = computed(() => buildTree(state))));
  return tree.value;
}

// A gesture on the session, shown before the server says what it made of it.
function withChange(early: EarlyState | undefined, session: TreeSession): TreeSession {
  if (!early) return session;
  const at = (what: SessionChange): string => sessionSubject(session.id, what);
  const pinned = earlyValue(early, at('pin')) as boolean | undefined;
  const name = earlyValue(early, at('name')) as string | undefined;
  const saying = (['pin', 'name', 'done', 'hide'] as const)
    .map((what) => earlyWords(early[at(what)]))
    .find((words) => words !== null);
  const left = hasLeft(early, at('hide'));
  if (pinned === undefined && name === undefined && !saying && !left) return session;
  // The menu follows the pin shown.
  const { can } = session;
  const pinnable = can.pin === true || can.unpin === true;
  return {
    ...session,
    ...(pinned === undefined ? {} : { pinned }),
    ...(pinned === undefined || !pinnable ? {} : { can: { ...can, pin: !pinned, unpin: pinned } }),
    ...(name === undefined ? {} : { name }),
    ...(saying ? { saying } : {}),
    ...(left ? { left } : {}),
  };
}

function withEarly(early: EarlyState | undefined, session: TreeSession): TreeSession {
  const shown = (item: string): boolean => !hasLeft(early, `${session.id}/${item}`);
  const listed = (items: PendingItem[]): PendingItem[] => items.filter((item) => shown(item.id));
  const pending = listed(session.pending);
  const aside = listed(session.aside ?? []);
  if (pending.length === session.pending.length && aside.length === (session.aside ?? []).length) {
    return session;
  }
  const entries = session.entries.flatMap((entry) => {
    const items = entry.items.filter(shown);
    if (items.length === entry.items.length) return [entry];
    return items.length > 0 ? [{ ...entry, items, count: items.length }] : [];
  });
  const gone = session.entries.length - entries.length;
  const waiting = Math.max(session.waiting - gone, 0);
  const settling = session.activity === 'waiting' && session.waiting > 0 && waiting === 0;
  return {
    ...session,
    pending,
    aside,
    entries,
    waiting,
    ...(settling ? { settling } : {}),
  };
}

// The session list gives every open session, the status view their agents: the view leaves out a
// session with no agent and no Main line.
function buildTree(state: Listed): TreeWorkspace[] {
  const views = new Map<string, { workspace: string; view: SessionView }>();
  const order: string[] = [];
  for (const status of state.snapshot?.workspaces ?? []) {
    const workspace = status.workspace ?? '';
    if (!order.includes(workspace)) order.push(workspace);
    for (const view of status.sessions) views.set(view.id, { workspace, view });
  }
  const byWorkspace = new Map<string, TreeSession[]>();
  const add = (workspace: string, session: TreeSession) => {
    if (!order.includes(workspace)) order.push(workspace);
    const list = byWorkspace.get(workspace) ?? [];
    list.push(withChange(state.early, withEarly(state.early, session)));
    byWorkspace.set(workspace, list);
  };
  const listed = new Set<string>();
  for (const summary of state.sessions) {
    listed.add(summary.id);
    add(summary.workspace ?? '', {
      id: summary.id,
      name: summary.name ?? summary.id.slice(0, 8),
      title: summary.title,
      mode: summary.mode,
      served: summary.mode === 'server',
      can: summary.can,
      holder: summary.holder ?? null,
      activity: summary.activity,
      age: summary.age,
      archivedAt: summary.archivedAt,
      temp: summary.kind === 'temp',
      pinned: summary.pinned === true,
      lastActiveAt: summary.lastActiveAt ?? null,
      waiting: views.get(summary.id)?.view.waitingCount ?? summary.waitingCount,
      ...waitingList(
        views.get(summary.id)?.view ?? {
          pending: state.unviewed?.[summary.id] ?? [],
          entries: state.unviewedEntries?.[summary.id],
        },
      ),
      aside: views.get(summary.id)?.view.aside ?? [],
      view: views.get(summary.id)?.view ?? null,
    });
  }
  for (const [id, { workspace, view }] of views) {
    if (listed.has(id)) continue;
    add(workspace, {
      id,
      name: view.name ?? id.slice(0, 8),
      title: view.title,
      mode: view.mode,
      served: view.mode === 'server',
      can: view.can,
      holder: view.holder ?? null,
      activity: view.activity,
      age: view.age,
      archivedAt: view.archivedAt,
      temp: view.kind === 'temp',
      pinned: view.pinned === true,
      lastActiveAt: null,
      waiting: view.waitingCount,
      ...waitingList(view),
      aside: view.aside ?? [],
      view,
    });
  }
  return order.map((name) => ({ name, sessions: byWorkspace.get(name) ?? [] }));
}

// What waits in a session. undefined: not known yet; a session that left the list waits on nothing.
export function waitingIn(
  state: Listed & Pick<DeskState, 'sessionsRead'>,
  id: string,
): PendingItem[] | undefined {
  const session = treeOf(state)
    .flatMap((item) => item.sessions)
    .find((item) => item.id === id);
  if (!session) return state.sessionsRead && state.snapshot ? [] : undefined;
  if (!session.view && !state.unviewed?.[id] && session.waiting > 0) return undefined;
  return session.pending;
}

const HOLDER_MARKS: Record<SessionHolder, { text: string; title: string }> = {
  server: { text: 'gui', title: 'Attached to the server: write to it here' },
  terminal: { text: 'terminal', title: 'Open in a terminal: read-only here' },
  none: { text: 'detached', title: 'Attached to nothing: a message here attaches it' },
};

// Where the session runs; none for one held by nothing that can no longer be attached.
export function holderMark(
  session: Pick<TreeSession, 'holder' | 'can'>,
): { text: string; title: string } | null {
  if (!session.holder) return null;
  if (session.holder === 'none' && !session.can.message && !session.can.takeOver) return null;
  return HOLDER_MARKS[session.holder];
}

function listedAgents(session: Pick<TreeSession, 'view'>): string[] {
  const view = session.view;
  if (!view) return [];
  const names = view.agents.map((agent) => agent.name);
  for (const job of view.jobs) {
    for (const done of job.finished) {
      if (!names.includes(done.name)) names.push(done.name);
    }
  }
  return names;
}

export function unreadHint(own: boolean, agents: readonly string[]): string {
  const named = agents.length > 0 ? `New in ${agents.join(', ')}` : '';
  if (own && named) return `New reply · ${named}`;
  return named || 'New reply';
}

// The session row: a thread still unread, and newer than the last time this session was opened.
export function sessionNews(
  session: Pick<TreeSession, 'view'>,
  arrived: (agent: string | null) => string | undefined,
  opened: string | undefined,
  unread: (agent: string | null) => boolean,
): { own: boolean; agents: string[] } {
  const newer = (agent: string | null) =>
    unread(agent) && (!opened || later(arrived(agent), opened));
  return {
    own: newer(null),
    agents: listedAgents(session).filter((name) => newer(name)),
  };
}

export type SessionAction = 'done' | 'hide' | 'pin' | 'unpin' | 'rename' | 'detach' | 'archive';

// What the server offers on a session, in menu order, Done and Detach also when it says why not; an
// older one says nothing of Done and Hide.
export function sessionActions(can: SessionCan): SessionAction[] {
  const blocked = { done: can.doneBlocked, detach: can.detachBlocked };
  return (['done', 'hide', 'pin', 'unpin', 'rename', 'detach', 'archive'] as const).filter(
    (action) =>
      can[action] === true ||
      ((action === 'done' || action === 'detach') && blocked[action] !== undefined),
  );
}

export interface RowState {
  text: string;
  tone: 'waiting' | 'running' | 'idle';
}

// The second line of a session row.
export function rowState(
  session: Pick<TreeSession, 'waiting' | 'activity' | 'settling'> & {
    view: Pick<SessionView, 'turn'> | null;
  },
): RowState {
  const failed = session.view?.turn === 'failed' ? 'turn failed' : null;
  const waits = session.waiting > 0 ? `${session.waiting} waiting` : null;
  const told = [waits, failed].filter(Boolean).join(' · ');
  if (told) return { text: told, tone: 'waiting' };
  if (session.settling) return { text: '…', tone: 'idle' };
  if (session.activity === 'waiting') return { text: 'waiting', tone: 'waiting' };
  return { text: session.activity, tone: session.activity === 'running' ? 'running' : 'idle' };
}

// A stored `running` status outlives what ran it.
export function runningAgents({ view }: Pick<TreeSession, 'view'>): SessionView['running'] {
  return view?.running.filter((agent) => !agent.stopped) ?? [];
}

export type SessionFilter = 'all' | 'waiting' | 'running';

export const SESSION_FILTERS: readonly { id: SessionFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'running', label: 'Running' },
];

export interface SessionGroups {
  recent: TreeSession[];
  past: TreeSession[];
  // Dormant sessions have no row: the sidebar only counts them. The name filter leaves them out.
  dormant: TreeSession[];
}

// The selected session stays in the main list whatever its age, so it is never lost from the tree.
export function groupSessions(
  sessions: TreeSession[],
  filter: string,
  selected: string | null = null,
  show: SessionFilter = 'all',
): SessionGroups {
  const needle = filter.trim().toLowerCase();
  const matches = (session: TreeSession) =>
    (!session.left || session.id === selected) &&
    (!needle || session.name.toLowerCase().includes(needle)) &&
    (show === 'all' ||
      rowState(session).tone === show ||
      (show === 'running' && runningAgents(session).length > 0));
  const out = (session: TreeSession) => session.age === 'dormant' || session.age === 'archived';
  const recent = sessions.filter(
    (session) =>
      matches(session) && (session.age === 'recent' || (out(session) && session.id === selected)),
  );
  return {
    recent: recent.toSorted((a, b) => Number(b.pinned) - Number(a.pinned)),
    past: sessions.filter((session) => matches(session) && session.age === 'past'),
    dormant:
      show === 'all'
        ? sessions.filter((session) => session.age === 'dormant' && session.id !== selected)
        : [],
  };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function timeLabel(iso: string | null, now: Date = new Date()): string {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return '';
  const age = now.getTime() - at.getTime();
  if (age < MINUTE) return 'now';
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min`;
  if (age < DAY) return `${Math.floor(age / HOUR)} h`;
  // A week back would read as today's weekday.
  const midnight = (date: Date) => new Date(date.toDateString()).getTime();
  return Math.round((midnight(now) - midnight(at)) / DAY) < 7
    ? at.toLocaleDateString('en-US', { weekday: 'short' })
    : at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function workspaceChoice(wanted: string | undefined, tree: TreeWorkspace[]): string {
  return wanted ?? tree[0]?.name ?? '';
}

const GROUPS_KEY = 'rucher.gui.tree';

export type GroupName = 'recent' | 'past';

// Open state by `workspace/group`; a group never touched follows `isOpen`'s default.
export function readGroups(storage: Pick<Storage, 'getItem'> | undefined): Record<string, boolean> {
  try {
    const saved: unknown = JSON.parse(storage?.getItem(GROUPS_KEY) ?? 'null');
    return saved && typeof saved === 'object' && !Array.isArray(saved)
      ? (saved as Record<string, boolean>)
      : {};
  } catch {
    return {};
  }
}

export function writeGroups(
  storage: Pick<Storage, 'setItem'> | undefined,
  groups: Record<string, boolean>,
): void {
  try {
    storage?.setItem(GROUPS_KEY, JSON.stringify(groups));
  } catch {
    // Without storage, the groups fall back to their defaults next time.
  }
}

export function isOpen(
  groups: Record<string, boolean>,
  workspace: string,
  group: GroupName,
): boolean {
  return groups[`${workspace}/${group}`] ?? group !== 'past';
}

// A modified key belongs to the app's shortcuts, not to the tree's own keys.
export function hasModifier(event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey'>): boolean {
  return event.altKey || event.ctrlKey || event.metaKey;
}
