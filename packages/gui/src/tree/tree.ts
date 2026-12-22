import type {
  Mode,
  SessionActivity,
  SessionAge,
  SessionCan,
  SessionHolder,
  SessionSummary,
} from '@rucher/protocol';
import { type AgentView, type SessionView, stepLabel } from '../desk/status.ts';
import type { DeskState } from '../desk/store.ts';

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
  lastActiveAt: string | null;
  view: SessionView | null;
}

export interface TreeWorkspace {
  name: string;
  sessions: TreeSession[];
}

// The session list gives every open session, the status view their agents: the view leaves out a
// session with no agent and no Main line.
export function treeOf(state: Pick<DeskState, 'snapshot' | 'sessions'>): TreeWorkspace[] {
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
    list.push(session);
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
      lastActiveAt: summary.lastActiveAt ?? null,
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
      lastActiveAt: null,
      view,
    });
  }
  return order.map((name) => ({ name, sessions: byWorkspace.get(name) ?? [] }));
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

// The run tag of the session's main: the status view first, else the session list.
export function mainRunTag(
  view: Pick<SessionView, 'runTag'> | null,
  summary: Pick<SessionSummary, 'runTag'> | undefined,
): string | null {
  return view?.runTag ?? summary?.runTag ?? null;
}

// The agent row's second line: its run tag, its workflow step and, running, where it comes from.
export function agentMeta(agent: AgentView): string {
  return [
    agent.runTag,
    stepLabel(agent),
    agent.status === 'running' && !agent.blocked ? agent.actionText : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

// The session's row stands for its main, and for its agents while they have no row.
export function sessionUnread(
  session: Pick<TreeSession, 'view'>,
  agentsShown: boolean,
  unread: (agent: string | null) => boolean,
): boolean {
  if (unread(null)) return true;
  return !agentsShown && (session.view?.agents.some((agent) => unread(agent.name)) ?? false);
}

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
  pinned: string | null = null,
): SessionGroups {
  const needle = filter.trim().toLowerCase();
  const matches = (session: TreeSession) => !needle || session.name.toLowerCase().includes(needle);
  const out = (session: TreeSession) => session.age === 'dormant' || session.age === 'archived';
  return {
    recent: sessions.filter(
      (session) =>
        matches(session) && (session.age === 'recent' || (out(session) && session.id === pinned)),
    ),
    past: sessions.filter((session) => matches(session) && session.age === 'past'),
    dormant: sessions.filter((session) => session.age === 'dormant' && session.id !== pinned),
  };
}

const pad = (value: number) => String(value).padStart(2, '0');

// HH:MM for today, else DD.MM.
export function timeLabel(iso: string | null, now: Date = new Date()): string {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return '';
  const today = at.toDateString() === now.toDateString();
  return today
    ? `${pad(at.getHours())}:${pad(at.getMinutes())}`
    : `${pad(at.getDate())}.${pad(at.getMonth() + 1)}`;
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
