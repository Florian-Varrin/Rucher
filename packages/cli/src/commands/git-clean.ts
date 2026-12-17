import { basename, join } from 'node:path';
import { type AgentWorktree, branchPrefix, type Carnet } from '@rucher/core';
import { git, realPath, strictlyInside, worktreesDirectory } from '@rucher/system';
import type { Io } from '../io.ts';

export interface GitCleanOptions {
  force?: boolean | undefined;
  dryRun?: boolean | undefined;
}

interface Worktree {
  path: string;
  branch?: string | undefined;
  locked: boolean;
  prunable: boolean;
}

function listWorktrees(repo: string): Worktree[] {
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
  agents: readonly AgentWorktree[],
  path: string,
  leaf: string,
): readonly AgentWorktree[] {
  const byPath = agents.filter((agent) => realPath(agent.worktree) === path);
  if (byPath.length) return byPath;
  return agents.filter((agent) => {
    const name = basename(agent.worktree);
    return name === leaf || name.endsWith(`-${leaf}`);
  });
}

function keepReasons(agents: readonly AgentWorktree[], worktree: Worktree | undefined): string[] {
  const reasons: string[] = [];
  if (agents.length && !agents.some((agent) => agent.committed)) {
    reasons.push(`${agents.map((agent) => agent.name).join(', ')} closed without committed`);
  }
  if (worktree?.locked) reasons.push('locked');
  if (worktree && !worktree.prunable && git(worktree.path, ['status', '--porcelain']).trim()) {
    reasons.push('uncommitted changes');
  }
  return reasons;
}

function removeWorktree(repo: string, worktree: Worktree, force: boolean): void {
  const forced = !force ? [] : worktree.locked ? ['--force', '--force'] : ['--force'];
  git(repo, ['worktree', 'remove', ...forced, worktree.path]);
}

export function gitCleanup(carnet: Carnet, io: Io, options: GitCleanOptions = {}): void {
  const workspace = carnet.workspace;
  if (!workspace) return;
  const prefix = branchPrefix(carnet.env, workspace);
  const root = realPath(worktreesDirectory(workspace));
  const agents = carnet.agents.worktrees();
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
      const owners = agentsOf(agents, path, basename(branch));
      if (owners.some((agent) => agent.open)) continue;
      const what = worktree ? `${branch} and its worktree ${worktree.path}` : branch;
      try {
        const reasons = keepReasons(owners, worktree);
        if (reasons.length && !options.force) {
          io.stdout(`kept ${what}: ${reasons.join(', ')} (--force removes it)\n`);
          continue;
        }
        if (options.dryRun) {
          io.stdout(`would remove ${what}\n`);
          continue;
        }
        if (worktree) removeWorktree(repo.path, worktree, Boolean(options.force));
        git(repo.path, ['branch', '-D', branch]);
        io.stdout(`removed ${what}\n`);
      } catch (error) {
        io.stdout(`could not remove ${what}: ${(error as Error).message}\n`);
      }
    }
  }
}
