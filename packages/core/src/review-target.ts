import { exists, readFile, reviewTargetDirectory } from '@rucher/system';
import { join } from 'node:path';

export const TARGET_TEXT = 'target.md';
export const TARGET_DATA = 'target.json';

/** Patches written ahead of the step that reads them. */
export interface PreparedTarget {
  stamp: string;
  // When it was made.
  at: number;
  // Gives it to the agent, with no work left but to move files.
  place(agentId: number): void;
  discard(): void;
}

interface Owner {
  runDirectory: string;
}

function read(workspace: Owner, agentId: number, file: string): string | undefined {
  const path = join(reviewTargetDirectory(workspace, agentId), file);
  if (!exists(path)) return undefined;
  return readFile(path);
}

/** What an agent was given to read, when its target names no agent. */
export function reviewTargetText(workspace: Owner, agentId: number): string | undefined {
  return read(workspace, agentId, TARGET_TEXT)?.trimEnd();
}

/** The repos that text covers with something to read. */
export function reviewTargetRepos(workspace: Owner, agentId: number): string[] {
  const data = read(workspace, agentId, TARGET_DATA);
  return data ? (JSON.parse(data) as { repos: string[] }).repos : [];
}
