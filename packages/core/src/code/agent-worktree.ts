import { RucherError } from '@rucher/protocol';
import { resolve } from 'node:path';
import { git, SystemError } from '@rucher/system';
import type { Carnet } from '../carnet.ts';
import type { WorkspaceProvider } from '../workspace-provider.ts';
import { worktreePlaceFor, worktreeRequired, worktreeCommandFor } from './worktree-name.ts';

export interface AgentWorktree {
  path: string;
  branch: string;
  // The commit it starts from, resolved when none was given.
  base: string;
  repo: string;
}

// The repo a server-made worktree branches from: the one named, else the workspace's only one.
export function worktreeRepo(
  carnet: Carnet,
  session: string,
  name: string,
  kind: string,
  repo?: string,
): string {
  const repos = carnet.workspace?.repos ?? [];
  if (repo) {
    const found = repos.find(
      (candidate) => candidate.name === repo || candidate.path === resolve(repo),
    );
    if (!found) {
      throw new RucherError(
        'REPO_NOT_FOUND',
        `No repo ${repo} in this workspace`,
        'rucher ws show',
      );
    }
    return found.path;
  }
  if (repos.length === 1) return repos[0]!.path;
  throw new RucherError(
    'WORKTREE_REQUIRED',
    repos.length
      ? `${kind} works in a worktree and the workspace has ${repos.length} repos (${repos.map((candidate) => candidate.name).join(', ')}): name the repo`
      : worktreeRequired(kind, worktreeCommandFor(carnet, session, name)),
  );
}

function failed(error: unknown): never {
  if (error instanceof SystemError) throw new RucherError('COMMAND_FAILED', error.message);
  throw error;
}

// The server has no main to run git for it: it makes the worktree the main would have made, with
// the same branch and place, from the main checkout's HEAD unless a base is given.
export function createAgentWorktree(
  carnet: Carnet,
  session: string,
  input: { name: string; kind: string; baseCommit?: string | undefined; repo?: string | undefined },
): AgentWorktree {
  const repo = worktreeRepo(carnet, session, input.name, input.kind, input.repo);
  const { branch, path } = worktreePlaceFor(carnet, session, input.name);
  try {
    const base = git(repo, [
      'rev-parse',
      '--verify',
      `${input.baseCommit ?? 'HEAD'}^{commit}`,
    ]).trim();
    git(repo, ['worktree', 'add', '-b', branch, path, base]);
    return { path, branch, base, repo };
  } catch (error) {
    failed(error);
  }
}

// A launch that failed after its worktree was made leaves nothing behind.
export function removeAgentWorktree(worktree: AgentWorktree): void {
  try {
    git(worktree.repo, ['worktree', 'remove', '--force', worktree.path]);
    git(worktree.repo, ['branch', '-D', worktree.branch]);
  } catch {
    // The launch's own error is the one to report.
  }
}

export const WORKTREE_PROVIDER: WorkspaceProvider = {
  needed: (definition) => definition.access[0] === 'worktree',
  check: (carnet, session, input) => {
    worktreeRepo(carnet, session, input.name, input.kind, input.repo);
  },
  provide: (carnet, session, input) => {
    const worktree = createAgentWorktree(carnet, session, { ...input, baseCommit: input.base });
    return {
      path: worktree.path,
      base: worktree.base,
      discard: () => removeAgentWorktree(worktree),
    };
  },
  required: (carnet, session, input) =>
    worktreeRequired(input.kind, worktreeCommandFor(carnet, session, input.name, input.base)),
};
