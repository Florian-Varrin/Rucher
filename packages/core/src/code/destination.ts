import { type DestinationInput, RucherError } from '@rucher/protocol';
import type { ProviderData } from '@rucher/carnet';
import { exists, git, realPath, rm, SystemError, worktreesDirectory } from '@rucher/system';
import { basename, join, resolve } from 'node:path';
import * as z from 'zod/v4';
import type { Carnet } from '../carnet.ts';
import { outsideCopy, refuseOutsideCopy } from '../data-home.ts';
import type { Workspace } from '../workspace/workspace.ts';
import { listWorktrees } from './git-clean.ts';
import { worktreeSuffix } from './worktree-name.ts';

const DestinationSchema = z.object({
  name: z.string(),
  from: z.string().optional(),
  // By repo path, the commit the branch held when the job took it.
  starts: z.record(z.string(), z.string()),
});
export type Destination = z.infer<typeof DestinationSchema>;

export function destinationOf(job: { destination: ProviderData | null }): Destination | undefined {
  return job.destination ? DestinationSchema.parse(job.destination) : undefined;
}

// Where the folders made for destinations go.
export function destinationFolders(workspace: Workspace): string {
  return join(worktreesDirectory(workspace), 'branches');
}

export interface DestinationFolder {
  path: string;
  // Where that is, in words.
  place: string;
  // Takes back the folder made by this call.
  discard(): void;
}

const refuse = (message: string): never => {
  throw new RucherError('INVALID_INPUT', message);
};

function commitOf(repo: string, ref: string): string | undefined {
  try {
    return git(repo, [
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      `${ref}^{commit}`,
    ]).trim();
  } catch {
    return undefined;
  }
}

const tip = (repo: string, name: string) => commitOf(repo, `refs/heads/${name}`);

function checkName(repo: string, name: string): void {
  try {
    if (name.startsWith('-') || name === 'HEAD') throw new Error();
    git(repo, ['check-ref-format', `refs/heads/${name}`]);
  } catch {
    refuse(`${name} is not a branch name git allows: give the destination another name`);
  }
}

// What taking the branch in this repo amounts to, refused before anything is written.
function inspect(
  carnet: Carnet,
  repo: string,
  { name, from }: { name: string; from?: string | undefined },
): { repo: string; commit: string; missing: boolean } {
  checkName(repo, name);
  refuseOutsideCopy(outsideCopy(carnet, 'the repo', repo));
  const held = tip(repo, name);
  if (from === undefined) {
    if (held) return { repo, commit: held, missing: false };
    return refuse(
      `${basename(repo)} has no branch ${name}: give the destination from, the commit or branch it starts from`,
    );
  }
  const start = commitOf(repo, from) ?? refuse(`${basename(repo)} has no commit named ${from}`);
  if (held && held !== start) {
    refuse(
      `${basename(repo)} already has a branch ${name}, which is not at ${from}: leave from out to take it as it is`,
    );
  }
  return { repo, commit: start, missing: !held };
}

function createBranch(repo: string, name: string, commit: string): () => void {
  git(repo, ['branch', '--no-track', name, commit]);
  return () => {
    try {
      // Only while it still holds nothing of its own.
      git(repo, ['update-ref', '-d', `refs/heads/${name}`, commit]);
    } catch {
      // The launch's own error is the one to report.
    }
  };
}

function named(workspace: Workspace, repo: string): string {
  const found = workspace.repos.find(
    (candidate) => candidate.name === repo || candidate.path === resolve(repo),
  );
  if (!found) {
    throw new RucherError('REPO_NOT_FOUND', `No repo ${repo} in this workspace`, 'rucher ws show');
  }
  return found.path;
}

export interface Taken {
  destination: Destination;
  discard(): void;
}

/**
 * What a job delivers to once `input` is added to what it holds: each repo it names has the branch,
 * created from `from` where it is missing.
 */
export function takeDestination(
  carnet: Carnet,
  held: Destination | undefined,
  input: DestinationInput,
): Taken {
  const workspace = carnet.workspace;
  if (!workspace?.repos.length) return refuse('A destination needs a workspace with a repo');
  // A job that holds no `from` takes one for the repos it has not taken yet.
  const untaken = held ? workspace.repos.filter((repo) => !held.starts[repo.path]) : [];
  const given =
    held?.from === undefined &&
    input.from !== undefined &&
    untaken.some((repo) => commitOf(repo.path, input.from!));
  if (
    held &&
    (input.name !== held.name || (input.from !== undefined && input.from !== held.from && !given))
  ) {
    refuse(
      `The job already delivers to ${held.name}${held.from ? ` from ${held.from}` : ''}: leave destination out, or launch in another job`,
    );
  }
  const wanted = held
    ? { ...held, from: held.from ?? input.from }
    : { name: input.name, from: input.from, starts: {} };
  if (!held && !input.repos && workspace.repos.length > 1) {
    refuse(
      `The workspace has ${workspace.repos.length} repos (${workspace.repos.map((repo) => repo.name).join(', ')}): name those of the destination in repos`,
    );
  }
  const repos = input.repos
    ? input.repos.map((repo) => named(workspace, repo))
    : held
      ? []
      : [workspace.repos[0]!.path];
  return takeIn(carnet, wanted, repos);
}

/** The destination with these repos too. */
export function takeIn(carnet: Carnet, held: Destination, repos: readonly string[]): Taken {
  const found = [...new Set(repos)]
    .filter((repo) => !held.starts[repo])
    .map((repo) => inspect(carnet, repo, held));
  const made: (() => void)[] = [];
  const discard = () => made.splice(0).forEach((undo) => undo());
  try {
    for (const { repo, commit, missing } of found) {
      if (missing) made.push(createBranch(repo, held.name, commit));
    }
  } catch (error) {
    discard();
    failed(error);
  }
  const starts = Object.fromEntries(found.map(({ repo, commit }) => [repo, commit]));
  return {
    destination: {
      name: held.name,
      ...(held.from === undefined ? {} : { from: held.from }),
      starts: { ...held.starts, ...starts },
    },
    discard,
  };
}

function failed(error: unknown): never {
  if (error instanceof SystemError) throw new RucherError('COMMAND_FAILED', error.message);
  throw error;
}

const commonDirectory = (folder: string) =>
  realPath(git(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim());

const topLevel = (folder: string) => realPath(git(folder, ['rev-parse', '--show-toplevel']).trim());

const branchOf = (folder: string) => git(folder, ['branch', '--show-current']).trim();

// Another folder would leave the job's applied work behind, uncommitted.
function refuseLeftWork(carnet: Carnet, session: string, job: number, repo: string, name: string) {
  const common = commonDirectory(repo);
  for (const apply of carnet.applies.ofJob(session, job)) {
    const written = (folder: string) =>
      apply.state === 'applying' ||
      apply.state === 'applied' ||
      // A failed check leaves its changes in place.
      !!apply.blocked?.some((block) => block.repo === folder && block.cause === 'check');
    for (const { repo: folder } of apply.repos) {
      if (!written(folder)) continue;
      if (!exists(folder) || commonDirectory(folder) !== common) continue;
      if (branchOf(folder) === name) continue;
      if (!git(folder, ['status', '--porcelain', '--untracked-files=normal']).trim()) continue;
      refuse(
        `The job's applied, uncommitted work is in ${folder}, which left ${name}: check ${name} out there again, or commit that work`,
      );
    }
  }
}

// git keeps what it made when a hook fails the add. `deleted`: a folder removed by hand stays so.
function addFolder(repo: string, target: string, name: string, deleted: boolean): void {
  const existed = exists(target);
  try {
    // Forced over the registration of a folder deleted by hand.
    git(repo, ['worktree', 'add', ...(deleted ? ['--force'] : []), target, name]);
  } catch (error) {
    if (!existed) {
      if (!deleted) removeFolder(repo, target);
      rm(target, { recursive: true, force: true });
    }
    throw error;
  }
}

function removeFolder(repo: string, path: string): void {
  try {
    git(repo, ['worktree', 'remove', '--force', path]);
  } catch {
    // The launch's own error is the one to report.
  }
}

function folderPlace(repo: string, path: string, made: boolean): string {
  if (path === topLevel(repo)) return `the main folder of ${basename(repo)}`;
  return made
    ? `a separate folder of ${basename(repo)}, ${path}`
    : `${path}, where ${basename(repo)} already has it checked out`;
}

/**
 * The folder that has the destination's branch checked out in this repo, made when none does. The
 * branch is one the job has taken there.
 */
export function destinationFolder(
  carnet: Carnet,
  session: string,
  job: number | undefined,
  repo: string,
  { name }: Destination,
): DestinationFolder {
  const workspace = carnet.workspace!;
  try {
    if (!tip(repo, name)) {
      refuse(
        `The destination branch ${name} is gone from ${basename(repo)}, and is never made again: restore it`,
      );
    }
    if (job !== undefined) refuseLeftWork(carnet, session, job, repo, name);
    const holder = listWorktrees(repo).find((tree) => tree.branch === name);
    if (holder && exists(holder.path)) {
      const path = topLevel(holder.path);
      return { path, place: folderPlace(repo, path, false), discard: () => {} };
    }
    const leaf = `${basename(repo)}-${name.replace(/[^A-Za-z0-9._-]+/g, '-')}-${worktreeSuffix()}`;
    const target = holder?.path ?? join(destinationFolders(workspace), leaf);
    refuseOutsideCopy(
      outsideCopy(carnet, 'the repo', repo) ?? outsideCopy(carnet, 'the folder', target),
    );
    addFolder(repo, target, name, !!holder);
    const path = topLevel(target);
    return {
      path,
      place: folderPlace(repo, path, true),
      discard: () => removeFolder(repo, path),
    };
  } catch (error) {
    failed(error);
  }
}
