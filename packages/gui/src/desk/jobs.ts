import { plainLine } from '../chat/tools.ts';
import type { JobView, PendingItem } from '@rucher/protocol';
import type { AgentView, SessionView } from './status.ts';

export interface JobGroup {
  key: string;
  title: string;
  agents: AgentView[];
  finished: JobView['finished'];
}

// The open jobs with their agents, then the agents no job lists.
export function jobGroups(view: Pick<SessionView, 'jobs' | 'agents'> | null): JobGroup[] {
  if (!view) return [];
  const groups = view.jobs.map((job): JobGroup => ({
    key: String(job.id),
    title: job.title,
    agents: job.agents.flatMap((name) => view.agents.filter((agent) => agent.name === name)),
    finished: job.finished,
  }));
  const listed = new Set(groups.flatMap((group) => group.agents.map((agent) => agent.name)));
  const rest = view.agents.filter((agent) => !listed.has(agent.name));
  return rest.length > 0
    ? [...groups, { key: 'none', title: 'No job', agents: rest, finished: [] }]
    : groups;
}

// The two lines of a waiting row: the work, then who waits and for what.
export function waitingLines(item: PendingItem): { work: string; what: string } {
  const text = plainLine(item.text.split('\n').find((line) => line.trim()) ?? '');
  const who = [item.agent, item.what].filter(Boolean).join(' · ');
  if (item.job) return { work: item.job.title, what: who || item.title };
  return item.agent
    ? { work: item.agent, what: item.what || text }
    : { work: item.title, what: text };
}
