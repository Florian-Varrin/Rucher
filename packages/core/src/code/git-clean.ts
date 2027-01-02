import { basename, join } from 'node:path';
import type { IsolatedAgent } from '@rucher/carnet';
import {
  exists,
  git,
  processStart,
  realPath,
  strictlyInside,
  worktreesDirectory,
} from '@rucher/system';
import type { Carnet } from '../carnet.ts';
import { outsideCopy } from '../data-home.ts';
import { type Destination, destinationFolders, destinationOf } from './destination.ts';
import { dropRecord, goneKept, present, type UnderWay, underWays } from './under-way.ts';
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
  underWay?: UnderWay | undefined;
}

export function listWorktrees(repo: string): Worktree[] {
  let underWayAt: ReturnType<typeof underWays> | undefined;
  return git(repo, ['worktree', 'list', '--porcelain'])
    .split(/\n\n+/)
    .filter((block) => block.startsWith('worktree '))
    .map((block, index) => {
      const lines = block.split('\n');
      const field = (name: string) =>
        lines.find((line) => line === name || line.startsWith(`${name} `));
      const path = field('worktree')!.slice('worktree '.length);
      return {
        path,
        underWay: (underWayAt ??= underWays(repo))(path, index === 0),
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

interface Destinations {
  // Every branch a job delivers, or delivered, to.
  names: ReadonlySet<string>;
  // Whether an open job still delivers to this branch of this repo.
  aimed(repo: string, branch: string): boolean;
}

function destinations(carnet: Carnet): Destinations {
  const jobs = carnet.jobs.destinations().map(({ destination, aimed }) => ({
    ...destinationOf({ destination })!,
    aimed,
  }));
  return {
    names: new Set(jobs.map((job) => job.name)),
    aimed: (repo, branch) =>
      jobs.some(
        (job) =>
          job.aimed &&
          job.name === branch &&
          Object.keys(job.starts).some((path) => realPath(path) === realPath(repo)),
      ),
  };
}

// Git's status can be clean under these, which go with the folder.
const UNDER_WAY = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];

function folderKeepReasons(
  carnet: Carnet,
  repo: string,
  worktree: Worktree,
  held: Destinations,
): string[] {
  const reasons: string[] = [];
  const { underWay } = worktree;
  const branches = [worktree.branch, underWay?.branch].filter((name) => name !== undefined);
  const gone = !present(worktree.path);
  // A commit of a detached HEAD can be in no branch.
  if (!branches.length) reasons.push('no branch checked out');
  else if (branches.some((name) => held.aimed(repo, name))) {
    reasons.push('an open job delivers to its branch');
  }
  if (underWay) {
    const kept = gone
      ? goneKept(repo, worktree.path, underWay)
      : `a ${underWay.operation} under way (${underWay.operation === 'rebase' ? 'finish or abort it' : 'run git bisect reset'} there)`;
    if (kept) reasons.push(kept);
  }
  const applies = carnet.applies.repo(realPath(worktree.path));
  if (applies.queue.length) reasons.push('an apply waits there');
  if (applies.stack.length) reasons.push('applied changes not committed there');
  if (worktree.locked) reasons.push('locked');
  // git does not call a locked folder prunable, gone or not.
  if (gone || worktree.prunable) return reasons;
  if (git(worktree.path, ['status', '--porcelain', '--untracked-files=normal']).trim()) {
    reasons.push('uncommitted changes');
  }
  const own = git(worktree.path, ['rev-parse', '--absolute-git-dir']).trim();
  if (UNDER_WAY.some((head) => exists(join(own, head)))) {
    reasons.push('a merge, cherry-pick or revert under way');
  }
  return reasons;
}

// What git ignores at the top of a folder, which goes with it unseen.
function ignoredIn(folder: string): string[] {
  if (!present(folder)) return [];
  const args = ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'];
  return git(folder, args)
    .split('\0')
    .filter((entry) => entry && !entry.slice(0, -1).includes('/'));
}

interface FolderRemoval {
  // What needs the folder, which then stays.
  reasons: string[];
  // What goes with it unseen.
  ignored: string[];
}

// Removes a destination's folder unless something needs it.
function removeFolderUnlessNeeded(
  carnet: Carnet,
  repo: string,
  worktree: Worktree,
  held: Destinations,
  dryRun: boolean | undefined,
): FolderRemoval {
  const path = realPath(worktree.path);
  const foreign =
    outsideCopy(carnet, 'the repo', repo) ?? outsideCopy(carnet, 'the folder', worktree.path);
  if (foreign) return { reasons: [foreign], ignored: [] };
  let taken = false;
  try {
    // Held from the checks to the removal, so no apply starts writing in between.
    if (!dryRun) {
      taken = carnet.applies.lock({
        repos: [path],
        operation: 'unapply',
        holder: { processId: process.pid, start: processStart(process.pid) ?? '' },
      });
    }
    const busy = dryRun ? carnet.applies.repo(path).lock : !taken;
    const reasons = folderKeepReasons(carnet, repo, worktree, held);
    if (busy) reasons.push('an apply holds its lock');
    if (reasons.length) return { reasons, ignored: [] };
    const ignored = ignoredIn(worktree.path);
    if (!dryRun) {
      if (worktree.underWay) dropRecord(repo, worktree.path);
      else removeWorktree(repo, worktree, false);
    }
    return { reasons, ignored };
  } finally {
    if (taken) carnet.applies.release([path]);
  }
}

// Only the folder goes: the branch is the job's delivery.
function cleanDestinationFolder(
  carnet: Carnet,
  report: (line: string) => void,
  repo: string,
  worktree: Worktree,
  held: Destinations,
  dryRun: boolean | undefined,
): void {
  const branch = worktree.branch ?? worktree.underWay?.branch;
  const what = `the folder ${worktree.path}${branch ? ` of ${branch}` : ''}`;
  try {
    const { reasons, ignored } = removeFolderUnlessNeeded(carnet, repo, worktree, held, dryRun);
    const also = ignored.length ? `; also removed: ${ignored.join(', ')}` : '';
    if (reasons.length) report(`kept ${what}: ${reasons.join(', ')}`);
    else report(`${dryRun ? 'would remove' : 'removed'} ${what}, the branch stays${also}`);
  } catch (error) {
    report(`could not remove ${what}: ${(error as Error).message}`);
  }
}

export interface Released {
  // Why a former branch or folder stays.
  kept: string[];
  // Makes the removed branches again.
  restore(): void;
}

/**
 * Takes back, in each of these repos, the folder and the branch made for a destination, when they
 * hold nothing and nothing else uses them.
 */
export function releaseDestination(
  carnet: Carnet,
  destination: Destination,
  repos: readonly string[],
  // Those at work that were told to read its folders.
  readers: readonly string[],
): Released {
  const workspace = carnet.workspace!;
  const { name } = destination;
  const kept: string[] = [];
  const removed: (() => void)[] = [];
  const held = destinations(carnet);
  const others = carnet.jobs.destinations().map((job) => destinationOf(job)!);
  for (const repo of repos) {
    const start = destination.starts[repo]!;
    const leaf = basename(repo);
    try {
      const ref = `refs/heads/${name}`;
      const tip = git(repo, ['for-each-ref', '--format=%(objectname)', ref]).trim();
      if (!tip) continue;
      if (tip !== start) {
        kept.push(`kept ${name} in ${leaf}: it holds commits`);
        continue;
      }
      const holder = listWorktrees(repo).find(
        (tree) => tree.branch === name || tree.underWay?.branch === name,
      );
      if (holder) {
        const ours = strictlyInside(realPath(holder.path), realPath(destinationFolders(workspace)));
        const reasons = !ours
          ? ['it is checked out in a folder Rucher did not make']
          : readers.length
            ? [`${readers.join(', ')} at work there`]
            : removeFolderUnlessNeeded(carnet, repo, holder, held, false).reasons;
        if (reasons.length) {
          kept.push(`kept ${name} in ${leaf} and ${holder.path}: ${reasons.join(', ')}`);
          continue;
        }
      }
      const shared = others.some((other) => other.name === name && other.starts[repo]);
      const made = destination.made?.includes(repo);
      if (!made || shared || outsideCopy(carnet, 'the repo', repo)) continue;
      git(repo, ['update-ref', '-d', ref, start]);
      removed.push(() => git(repo, ['branch', '--no-track', name, start]));
    } catch (error) {
      kept.push(`kept ${name} in ${leaf}: ${(error as Error).message}`);
    }
  }
  return { kept, restore: () => removed.splice(0).forEach((undo) => undo()) };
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
  const held = destinations(carnet);
  const folders = realPath(destinationFolders(workspace));
  // A session named `branches` has its agents' worktrees there too.
  const spaces = new Set(agents.map((agent) => realPath(agent.isolatedSpace)));
  const forDestination = ({ path, branch, underWay }: Worktree) => {
    const name = branch ?? underWay?.branch;
    return (
      strictlyInside(realPath(path), folders) &&
      !spaces.has(realPath(path)) &&
      (!name?.startsWith(`${prefix}branches/`) || held.names.has(name))
    );
  };
  if (!options.dryRun) carnet.applies.releaseDead();
  for (const repo of workspace.repos) {
    let worktrees: Worktree[];
    let branches: string[];
    try {
      worktrees = listWorktrees(repo.path);
      branches = listBranches(repo.path, prefix);
    } catch {
      continue;
    }
    for (const worktree of worktrees.filter(forDestination)) {
      cleanDestinationFolder(carnet, report, repo.path, worktree, held, options.dryRun);
    }
    for (const branch of branches) {
      const worktree = worktrees.find((tree) => tree.branch === branch);
      if (held.names.has(branch) || (worktree && forDestination(worktree))) continue;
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
