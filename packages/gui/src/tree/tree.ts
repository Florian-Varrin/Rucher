import {
  DEFAULT_INTERFACE,
  type SessionActivity,
  type SessionAge,
  type SessionSummary,
} from '@rucher/protocol';
import { type AgentView, agentAction, runTag, type SessionView } from '../desk/status.ts';
import type { DeskState } from '../desk/store.ts';

export interface TreeSession {
  id: string;
  name: string;
  title: string;
  // Only a server session's main takes messages here.
  served: boolean;
  attached: 'server' | 'interactive' | null;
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

export function sessionTitle(session: {
  id: string;
  name: string | null;
  interface: string;
}): string {
  const name = session.name ?? session.id.slice(0, 8);
  return session.interface === DEFAULT_INTERFACE ? name : `${name} [${session.interface}]`;
}

// The session list gives every open session, the status view their agents: the view leaves out a
// session with no agent and no Main line. An archived session only shows while it is selected.
export function treeOf(
  state: Pick<DeskState, 'snapshot' | 'sessions'> & Partial<Pick<DeskState, 'selected'>>,
): TreeWorkspace[] {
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
  const shown = (age: SessionAge, id: string) =>
    age !== 'archived' || state.selected?.session === id;
  for (const summary of state.sessions.filter((item: SessionSummary) => shown(item.age, item.id))) {
    listed.add(summary.id);
    add(summary.workspace ?? '', {
      id: summary.id,
      name: summary.name ?? summary.id.slice(0, 8),
      title: sessionTitle(summary),
      served: summary.mode === 'server',
      attached: summary.attachedTo?.kind ?? null,
      activity: summary.activity,
      age: summary.age,
      archivedAt: summary.archivedAt,
      temp: summary.kind === 'temp',
      lastActiveAt: summary.lastActiveAt ?? null,
      view: views.get(summary.id)?.view ?? null,
    });
  }
  for (const [id, { workspace, view }] of views) {
    if (listed.has(id) || !shown(view.age, id)) continue;
    add(workspace, {
      id,
      name: view.name ?? id.slice(0, 8),
      title: sessionTitle(view),
      served: view.interface === 'rucher',
      attached: null,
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

// The run tag of the session's main: the status view first, else the session list.
export function mainRunTag(
  view: Pick<SessionView, 'harness' | 'model' | 'effort'> | null,
  summary: Pick<SessionSummary, 'harness' | 'model' | 'effort'> | undefined,
): string | null {
  return runTag({
    harness: view?.harness ?? summary?.harness,
    model: view?.model ?? summary?.model,
    effort: view?.effort ?? summary?.effort,
  });
}

// The agent row's second line: its run tag, its workflow step and, running, where it comes from.
export function agentMeta(
  agent: AgentView,
  workflow: string | undefined,
  harness: string | null | undefined,
): string {
  return [
    runTag({
      harness: agent.harness ?? harness,
      model: agent.model,
      effort: agent.effort,
      context: agent.context,
    }),
    workflow,
    agent.status === 'running' && !agent.blocked ? agentAction(agent) : null,
  ]
    .filter(Boolean)
    .join(' · ');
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
