import { fuzzy } from '../shell/fuzzy.ts';
import type { TreeSession, TreeWorkspace } from '../tree/tree.ts';
import { agentRecent, sessionRecent } from './recents.ts';

export interface GotoRow {
  id: string;
  label: string;
  detail: string;
  keys?: string | undefined;
  // dormant: listed once typed. elsewhere: never listed, only shown as a recent.
  list: 'always' | 'dormant' | 'elsewhere';
  run: () => void;
  resume?: (() => void) | undefined;
}

export interface Place {
  id: string;
  label: string;
  keys?: string | undefined;
  run: () => void;
}

export interface GotoSources {
  tree: readonly TreeWorkspace[];
  opened: readonly string[];
  // The session in view: its jobs and agents are listed.
  current: string | null;
  places: readonly Place[];
  session(id: string): void;
  resume(id: string): void;
  job(key: string): void;
  agent(session: string, name: string): void;
}

export function gotoRows(from: GotoSources): GotoRow[] {
  const sessions: GotoRow[] = [];
  const jobs: GotoRow[] = [];
  const agents: GotoRow[] = [];
  const agentsOf = (workspace: string, session: TreeSession) => {
    const viewed = session.id === from.current;
    for (const agent of session.view?.agents ?? []) {
      agents.push({
        id: agentRecent(session.id, agent.name),
        label: agent.name,
        detail: viewed ? `agent · ${agent.kind}` : `agent · ${workspace} / ${session.name}`,
        list: viewed ? 'always' : 'elsewhere',
        run: () => from.agent(session.id, agent.name),
      });
    }
  };
  for (const workspace of from.tree) {
    if (!from.opened.includes(workspace.name)) continue;
    for (const session of workspace.sessions) {
      if (session.age === 'archived') continue;
      const dormant = session.age === 'dormant';
      sessions.push({
        id: sessionRecent(session.id),
        label: `${workspace.name} / ${session.name}`,
        detail: dormant ? 'dormant' : 'session',
        list: dormant ? 'dormant' : 'always',
        run: () => from.session(session.id),
        resume: dormant && session.can.resume ? () => from.resume(session.id) : undefined,
      });
      agentsOf(workspace.name, session);
      if (session.id !== from.current) continue;
      for (const job of session.view?.jobs ?? []) {
        jobs.push({
          id: `job:${session.id}/${job.id}`,
          label: job.title,
          detail: 'job',
          list: 'always',
          run: () => from.job(String(job.id)),
        });
      }
    }
  }
  const places = from.places.map((place): GotoRow => ({
    id: `place:${place.id}`,
    label: place.label,
    detail: 'place',
    keys: place.keys,
    list: 'always',
    run: place.run,
  }));
  return [...sessions, ...jobs, ...agents, ...places];
}

// Every word typed is in the row. The name itself ranks first, then its start, then a word's, then
// the names that only have the letters.
export function matchGoto(query: string, rows: readonly GotoRow[]): GotoRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rank = (row: GotoRow): number => {
    const label = row.label.toLowerCase();
    const all = `${label} ${row.detail.toLowerCase()}`;
    if (!words.every((word) => all.includes(word))) return -1;
    const first = words[0] ?? '';
    if (label === words.join(' ')) return 0;
    if (label.startsWith(first)) return 1;
    return label.split(/[\s/_-]+/).some((part) => part.startsWith(first)) ? 2 : 3;
  };
  const ranks = rows.map((row) => ({ row, rank: rank(row) }));
  const others = ranks.filter((item) => item.rank < 0).map((item) => item.row);
  return ranks
    .filter((item) => item.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((item) => item.row)
    .concat(fuzzy(others, (row) => row.label, query));
}
