import { DEFAULT_INTERFACE, type SessionSummary } from '@rucher/protocol';
import type { SessionView } from '../pupitre/status.ts';
import type { PupitreState } from '../pupitre/store.ts';

export interface TreeSession {
  id: string;
  name: string;
  title: string;
  // Only a server session's main takes messages here.
  served: boolean;
  attached: 'server' | 'interactive' | null;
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
// session with no agent and no Main line.
export function treeOf(state: Pick<PupitreState, 'snapshot' | 'sessions'>): TreeWorkspace[] {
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
  for (const summary of state.sessions.filter(
    (item: SessionSummary) => item.status !== 'archived',
  )) {
    listed.add(summary.id);
    add(summary.workspace ?? '', {
      id: summary.id,
      name: summary.name ?? summary.id.slice(0, 8),
      title: sessionTitle(summary),
      served: summary.mode === 'server',
      attached: summary.attachedTo?.kind ?? null,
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
      view,
    });
  }
  return order.map((name) => ({ name, sessions: byWorkspace.get(name) ?? [] }));
}
