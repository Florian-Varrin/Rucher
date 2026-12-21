import { DEFAULT_INTERFACE, type SessionSummary } from '@rucher/protocol';
import { type AgentView, agentAction, runTag, type SessionView } from '../desk/status.ts';
import type { DeskState } from '../desk/store.ts';

export interface TreeSession {
  id: string;
  name: string;
  title: string;
  // Only a server session's main takes messages here.
  served: boolean;
  attached: 'server' | 'interactive' | null;
  status: 'running' | 'idle' | 'archived';
  temp: boolean;
  lastActiveAt: string | null;
  view: SessionView | null;
}

function rowStatus(item: Pick<SessionSummary, 'activity' | 'age'>): TreeSession['status'] {
  if (item.age === 'archived') return 'archived';
  return item.activity === 'idle' ? 'idle' : 'running';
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
  for (const summary of state.sessions.filter((item: SessionSummary) => item.age !== 'archived')) {
    listed.add(summary.id);
    add(summary.workspace ?? '', {
      id: summary.id,
      name: summary.name ?? summary.id.slice(0, 8),
      title: sessionTitle(summary),
      served: summary.mode === 'server',
      attached: summary.attachedTo?.kind ?? null,
      status: rowStatus(summary),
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
      title: sessionTitle(view),
      served: view.interface === 'rucher',
      attached: null,
      status: rowStatus(view),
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
    }),
    workflow,
    agent.status === 'running' && !agent.blocked ? agentAction(agent) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

export interface SessionGroups {
  running: TreeSession[];
  idle: TreeSession[];
}

export function groupSessions(sessions: TreeSession[], filter: string): SessionGroups {
  const needle = filter.trim().toLowerCase();
  const kept = needle
    ? sessions.filter((session) => session.name.toLowerCase().includes(needle))
    : sessions;
  return {
    running: kept.filter((session) => session.status === 'running'),
    idle: kept.filter((session) => session.status !== 'running'),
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

export async function loadArchivedSessions(
  request: (
    method: 'session.list',
    params: { workspace: string; all: boolean },
  ) => Promise<{ sessions: SessionSummary[] }>,
  workspace: string,
): Promise<TreeSession[]> {
  const { sessions } = await request('session.list', { workspace, all: true });
  return archivedSessions(sessions);
}

// The archived rows of a `session.list { all: true }` answer, as tree rows.
export function archivedSessions(sessions: SessionSummary[]): TreeSession[] {
  return sessions
    .filter((summary) => summary.age === 'archived')
    .map((summary) => ({
      id: summary.id,
      name: summary.name ?? summary.id.slice(0, 8),
      title: sessionTitle(summary),
      served: false,
      attached: null,
      status: rowStatus(summary),
      temp: summary.kind === 'temp',
      lastActiveAt: summary.lastActiveAt ?? null,
      view: null,
    }));
}

const GROUPS_KEY = 'rucher.gui.tree';

export type GroupName = 'running' | 'idle' | 'archived';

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
  return groups[`${workspace}/${group}`] ?? group !== 'archived';
}
