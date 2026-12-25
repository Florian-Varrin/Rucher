import type { ProviderData } from '@rucher/carnet';

/** What is kept about a worktree, a given base commit taking over the recorded one. */
export function providerData(
  kept: ProviderData | undefined,
  baseCommit: string | undefined,
): ProviderData | undefined {
  const data = { ...kept, ...(baseCommit ? { baseCommit } : {}) };
  return Object.keys(data).length ? data : undefined;
}
