import type { Agent } from '@rucher/carnet';

/** The commit an agent's worktree starts from, among what the code domain's provider keeps. */
export function baseCommitOf(agent: Pick<Agent, 'providerData'>): string | undefined {
  const base = agent.providerData?.baseCommit;
  return typeof base === 'string' ? base : undefined;
}
