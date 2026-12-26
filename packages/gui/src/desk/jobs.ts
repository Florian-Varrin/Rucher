import { plainLine } from '../chat/tools.ts';
import type { JobView, PendingEntry, PendingItem } from '@rucher/protocol';
import type { AgentView, SessionView } from './status.ts';

export interface JobGroup {
  key: string;
  title: string;
  agents: AgentView[];
  finished: JobView['finished'];
  progress?: JobView['progress'];
  // Set for a job an orchestrator leads.
  id?: number;
  leader?: JobView['leader'];
  // Absent for the agents no job lists.
  view?: JobView;
}

// The open jobs with their agents, then the agents no job lists.
export function jobGroups(view: Pick<SessionView, 'jobs' | 'agents'> | null): JobGroup[] {
  if (!view) return [];
  const groups = view.jobs.map((job): JobGroup => ({
    key: String(job.id),
    title: job.title,
    agents: job.agents.flatMap((name) => view.agents.filter((agent) => agent.name === name)),
    finished: job.finished,
    view: job,
    ...(job.leader ? { id: job.id, leader: job.leader } : {}),
    ...(job.progress ? { progress: job.progress } : {}),
  }));
  const listed = new Set(groups.flatMap((group) => group.agents.map((agent) => agent.name)));
  const rest = view.agents.filter((agent) => !listed.has(agent.name));
  return rest.length > 0
    ? [...groups, { key: 'none', title: 'No job', agents: rest, finished: [] }]
    : groups;
}

export interface WaitingRow {
  entry: PendingEntry;
  items: PendingItem[];
}

// Not left to its job's owner.
export const isMine = (item: PendingItem): boolean => item.expected?.who !== 'owner';

// The one to show of an agent's items: the user's first.
export const itemOf = (
  items: readonly PendingItem[],
  agent: string | null,
): PendingItem | undefined =>
  items.find((item) => item.agent === agent && isMine(item)) ??
  items.find((item) => item.agent === agent);

// An older server lists no entries: each item then stands for itself.
export function entriesOf(
  items: readonly PendingItem[],
  entries: readonly PendingEntry[] | undefined,
): PendingEntry[] {
  if (entries?.length) return [...entries];
  return items.filter(isMine).map((item) => ({
    id: item.id,
    items: [item.id],
    count: 1,
    blocking: 0,
    ...(item.what ? { what: item.what } : {}),
  }));
}

export function waitingRows(
  entries: readonly PendingEntry[],
  items: readonly PendingItem[],
): WaitingRow[] {
  const listed = new Map(items.map((item) => [item.id, item]));
  return entries.flatMap((entry) => {
    const own = entry.items.flatMap((id) => listed.get(id) ?? []);
    return own.length > 0 ? [{ entry, items: own }] : [];
  });
}

// The two lines of a waiting row: the work, then who waits and for what.
export function waitingLines(item: PendingItem, what = item.what): { work: string; what: string } {
  const text = plainLine(item.text.split('\n').find((line) => line.trim()) ?? '');
  const who = [item.agent, what].filter(Boolean).join(' · ');
  if (item.job) return { work: item.job.title, what: who || item.title };
  return item.agent ? { work: item.agent, what: what || text } : { work: item.title, what: text };
}
