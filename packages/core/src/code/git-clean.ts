import { basename, join } from 'node:path';
import type { IsolatedAgent } from '@rucher/carnet';
import { git, realPath, strictlyInside, worktreesDirectory } from '@rucher/system';
import type { Carnet } from '../carnet.ts';
import { outsideCopy } from '../data-home.ts';
import { guarded, holdsOnlyCopy } from './work-in.ts';
import { branchPrefix } from './worktree-name.ts';

export interface GitCleanOptions {
  force?: boolean | undefined;
  dryRun?: boolean | undefined;
}

export interface Worktree {
  path: string;
  branch?: string | undefined;
  locked: boolean;
  prunable: boolean;
}

export function listWorktrees(repo: string): Worktree[] {
  return git(repo, ['worktree', 'list', '--porcelain'])
    .split(/\n\n+/)
    .filter((block) => block.startsWith('worktree '))
    .map((block) => {
      const lines = block.split('\n');
      const field = (name: string) =>
        lines.find((line) => line === name || line.startsWith(`${name} `));
      return {
        path: field('worktree')!.slice('worktree '.length),
        branch: field('branch')?.slice('branch refs/heads/'.length),
        locked: field('locked') !== undefined,
        prunable: field('prunable') !== undefined,
      };
    });
}

function listBranches(repo: string, prefix: string): string[] {
  return git(repo, ['for-each-ref', '--format=%(refname)', `refs/heads/${prefix}`])
    .split('\n')
    .filter(Boolean)
    .map((ref) => ref.slice('refs/heads/'.length));
}

// The path pairs first; the leaf covers a branch whose worktree is gone or was renamed on merge.
function agentsOf(
  agents: readonly IsolatedAgent[],
  path: string,
  leaf: string,
): readonly IsolatedAgent[] {
  const byPath = agents.filter((agent) => realPath(agent.isolatedSpace) === path);
  if (byPath.length) return byPath;
  return agents.filter((agent) => {
    const name = basename(agent.isolatedSpace);
    return name === leaf || name.endsWith(`-${leaf}`);
  });
}

function keepReasons(agents: readonly IsolatedAgent[], worktree: Worktree | undefined): string[] {
  const reasons: string[] = [];
  if (agents.length && !agents.some((agent) => agent.committed)) {
    reasons.push(`${agents.map((agent) => agent.name).join(', ')} closed without committed`);
  }
  if (worktree?.locked) reasons.push('locked');
  if (
    worktree &&
    !worktree.prunable &&
    git(worktree.path, ['status', '--porcelain', '--untracked-files=normal']).trim()
  ) {
    reasons.push('uncommitted changes');
  }
  return reasons;
}

// Its own branch holds the only copy of its commit until a PR has it, so even --force keeps it.
function unshipped(agents: readonly IsolatedAgent[]): string | undefined {
  const names = agents.filter((agent) => agent.own && agent.committed && !agent.pr);
  return names.length
    ? `${names.map((agent) => agent.name).join(', ')} committed on its own branch, no PR (push it and open its PR first)`
    : undefined;
}

// A branch is <prefix><session>/<agent>-<suffix>: its agent, when no worktree path leads to it.
function ownersByName(agents: readonly IsolatedAgent[], leaf: string): IsolatedAgent[] {
  const name = leaf.replace(/-[a-z0-9]+$/, '');
  return agents.filter((agent) => agent.own && agent.name === name);
}

function removeWorktree(repo: string, worktree: Worktree, force: boolean): void {
  const forced = !force ? [] : worktree.locked ? ['--force', '--force'] : ['--force'];
  git(repo, ['worktree', 'remove', ...forced, worktree.path]);
}

// In a repo outside a copy, only what the copy's own agents made is its to remove.
function keptByCopy(
  carnet: Carnet,
  repo: string,
  owners: readonly IsolatedAgent[],
): string | undefined {
  for (const owner of owners) {
    const refusal = outsideCopy(carnet, `the worktree of ${owner.name}`, owner.isolatedSpace);
    if (refusal) return refusal;
  }
  return owners.length ? undefined : outsideCopy(carnet, 'the repo', repo);
}

export function gitCleanup(
  carnet: Carnet,
  report: (line: string) => void,
  options: GitCleanOptions = {},
): void {
  const workspace = carnet.workspace;
  if (!workspace) return;
  const prefix = branchPrefix(carnet.env, workspace);
  const root = realPath(worktreesDirectory(workspace));
  const agents = carnet.agents.isolated();
  for (const repo of workspace.repos) {
    let worktrees: Worktree[];
    let branches: string[];
    try {
      worktrees = listWorktrees(repo.path);
      branches = listBranches(repo.path, prefix);
    } catch {
      continue;
    }
    for (const branch of branches) {
      const worktree = worktrees.find((tree) => tree.branch === branch);
      const path = worktree ? realPath(worktree.path) : join(root, branch.slice(prefix.length));
      if (!strictlyInside(path, root)) continue;
      const found = agentsOf(agents, path, basename(branch));
      const owners = found.length ? found : ownersByName(agents, basename(branch));
      if (owners.some((agent) => agent.open)) continue;
      const what = worktree ? `${branch} and its worktree ${worktree.path}` : branch;
      try {
        const foreign = keptByCopy(carnet, repo.path, owners);
        if (foreign) {
          report(`kept ${what}: ${foreign}`);
          continue;
        }
        const own = unshipped(owners);
        if (own) {
          report(`kept ${what}: ${own}`);
          continue;
        }
        const reasons = keepReasons(owners, worktree);
        if (
          owners.some((agent) => guarded(carnet, agent)) &&
          holdsOnlyCopy(carnet, repo.path, branch)
        ) {
          reasons.push('commits that no other branch or remote holds');
        }
        if (reasons.length && !options.force) {
          report(`kept ${what}: ${reasons.join(', ')} (--force removes it)`);
          continue;
        }
        if (options.dryRun) {
          report(`would remove ${what}`);
          continue;
        }
        if (worktree) removeWorktree(repo.path, worktree, Boolean(options.force));
        git(repo.path, ['branch', '-D', branch]);
        report(`removed ${what}`);
      } catch (error) {
        report(`could not remove ${what}: ${(error as Error).message}`);
      }
    }
  }
}
