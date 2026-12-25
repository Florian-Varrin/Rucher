import { RucherError } from '@rucher/protocol';
import { resolve } from 'node:path';
import { type Agent, deliverOf } from '@rucher/carnet';
import { baseCommitOf } from '@rucher/render';
import { git, realPath, strictlyInside, SystemError, worktreesDirectory } from '@rucher/system';
import type { Carnet } from '../carnet.ts';
import type { WorkspaceProvider } from '../workspace-provider.ts';
import { outsideCopy, refuseOutsideCopy } from '../data-home.ts';
import { mainBranch } from './git-branches.ts';
import { listWorktrees, type Worktree } from './git-clean.ts';
import {
  branchPrefix,
  worktreePlaceFor,
  worktreeRequired,
  worktreeCommandFor,
} from './worktree-name.ts';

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
    'ISOLATION_REQUIRED',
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
  refuseOutsideCopy(outsideCopy(carnet, `the worktree of ${input.name}`, path));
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

// No uncommitted change, no untracked file, no commit past its base.
export function worktreeUnchanged(agent: Agent): boolean {
  if (!agent.isolatedSpace) return false;
  try {
    if (git(agent.isolatedSpace, ['status', '--porcelain', '--untracked-files=normal']).trim()) {
      return false;
    }
    const base = baseCommitOf(agent) ?? mainBranch(agent.isolatedSpace);
    if (!base) return false;
    return git(agent.isolatedSpace, ['rev-list', '--count', `${base}..HEAD`]).trim() === '0';
  } catch {
    return false;
  }
}

// Once its work is committed on the main checkout, its worktree holds nothing more: only a worktree
// under the run directory, and a branch git sees as merged, go.
export function releaseAgentWorktree(carnet: Carnet, agent: Agent): string | undefined {
  const workspace = carnet.workspace;
  if (!workspace || !agent.isolatedSpace || deliverOf(agent)?.target !== 'main') return undefined;
  if (outsideCopy(carnet, 'the worktree', agent.isolatedSpace)) {
    return 'worktree kept: outside this copy';
  }
  const path = realPath(agent.isolatedSpace);
  if (!strictlyInside(path, realPath(worktreesDirectory(workspace)))) return undefined;
  const sharing = carnet.agents
    .isolated()
    .filter((other) => other.open && realPath(other.isolatedSpace) === path)
    .map((other) => other.name);
  if (sharing.length) return `worktree kept: ${sharing.join(', ')} still works in it`;
  for (const repo of workspace.repos) {
    let tree: Worktree | undefined;
    try {
      tree = listWorktrees(repo.path).find((candidate) => realPath(candidate.path) === path);
    } catch {
      continue;
    }
    if (!tree) continue;
    if (tree.locked) return 'worktree kept: locked';
    try {
      git(repo.path, ['worktree', 'remove', '--force', tree.path]);
    } catch (error) {
      return `worktree kept: ${(error as Error).message}`;
    }
    const branch = tree.branch;
    if (!branch?.startsWith(branchPrefix(carnet.env, workspace))) return 'worktree removed';
    try {
      git(repo.path, ['branch', '-d', branch]);
      return 'worktree and branch removed';
    } catch {
      return `worktree removed, branch ${branch} kept: not merged`;
    }
  }
  return undefined;
}

export const WORKTREE_PROVIDER: WorkspaceProvider = {
  release: releaseAgentWorktree,
  unchanged: worktreeUnchanged,
  needed: (definition) => definition.access[0] === 'isolated',
  check: (carnet, session, input) => {
    worktreeRepo(carnet, session, input.name, input.kind, input.repo);
  },
  provide: (carnet, session, input) => {
    const worktree = createAgentWorktree(carnet, session, { ...input, baseCommit: input.base });
    return {
      path: worktree.path,
      data: { baseCommit: worktree.base, branch: worktree.branch },
      discard: () => removeAgentWorktree(worktree),
    };
  },
  required: (carnet, session, input) =>
    worktreeRequired(input.kind, worktreeCommandFor(carnet, session, input.name, input.base)),
};
