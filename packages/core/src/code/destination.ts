import { type DestinationInput, type DestinationView, RucherError } from '@rucher/protocol';
import { deliverOf, type ProviderData } from '@rucher/carnet';
import {
  exists,
  git,
  realPath,
  rm,
  strictlyInside,
  SystemError,
  worktreesDirectory,
} from '@rucher/system';
import { basename, join, resolve } from 'node:path';
import * as z from 'zod/v4';
import type { Carnet } from '../carnet.ts';
import { outsideCopy, refuseOutsideCopy } from '../data-home.ts';
import type { Workspace } from '../workspace/workspace.ts';
import { listWorktrees, type Worktree } from './git-clean.ts';
import { dropRecord, goneKept, middleOf, midway, present, underWayIn } from './under-way.ts';
import { worktreeSuffix } from './worktree-name.ts';

const DestinationSchema = z.object({
  name: z.string(),
  from: z.string().optional(),
  // By repo path, the commit the branch held when the job took it.
  starts: z.record(z.string(), z.string()).default({}),
  // The repos where the branch was created for the job.
  made: z.array(z.string()).optional(),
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

/** Refused when the repo's branch is not at `from`. */
export function requireAt(carnet: Carnet, repo: string, name: string, from: string): void {
  inspect(carnet, repo, { name, from });
}

export type Aimed = Pick<Destination, 'name' | 'from'> & { starts?: Destination['starts'] };

/** Why the job cannot take its destination in this repo; undefined when it has or can. */
export function startProblem(carnet: Carnet, repo: string, aimed: Aimed): string | undefined {
  if (aimed.starts?.[repo]) return undefined;
  try {
    inspect(carnet, repo, aimed);
  } catch (error) {
    if (error instanceof RucherError) return error.message;
    throw error;
  }
  return undefined;
}

/**
 * Where the destination is read in a repo, nothing made: the folder that has it checked out, and the
 * ref that stands for its HEAD while there is none.
 */
export function destinationRead(
  repo: string,
  { name, from, starts }: Aimed,
): { folder: string | undefined; head: string } {
  const holder = listWorktrees(repo).find((tree) => tree.branch === name);
  const folder = holder && exists(holder.path) ? topLevel(holder.path) : undefined;
  // A branch the job took and lost resolves to nothing: `from` only stands in before that.
  const untaken = !starts?.[repo] && from !== undefined && !tip(repo, name);
  return { folder, head: untaken ? from : `refs/heads/${name}` };
}

// Where to read each repo of a job with a destination, but the one at `except`.
function folderLines(
  workspace: Workspace | null | undefined,
  destination: Destination,
  except?: string,
): string[] {
  return (workspace?.repos ?? [])
    .filter((repo) => repo.path !== except)
    .map((repo) => {
      if (!destination.starts[repo.path]) {
        return `- ${repo.name}: not part of the destination, read its main folder ${repo.path}`;
      }
      const { folder } = destinationRead(repo.path, destination);
      if (!folder) return `- ${repo.name}: no folder has it checked out yet`;
      if (folder === topLevel(repo.path))
        return `- ${repo.name}: ${folder}, which has it checked out`;
      return `- ${repo.name}: ${folder}, not the main folder ${repo.path}`;
    });
}

/** Which branch a job works on and where to read it; `space` is the agent's own worktree. */
export function destinationText(
  workspace: Workspace | null | undefined,
  destination: Destination,
  space: string | null,
): string {
  const { name } = destination;
  if (space) {
    const own = repoOfFolder(workspace, space)?.path;
    const others = folderLines(workspace, destination, own);
    return [
      `The job works on branch ${name}, which your worktree starts from: work there. The main folder of that repo is not the code to read.`,
      ...(others.length ? ['Read the other repos here, never writing in them:', ...others] : []),
    ].join('\n');
  }
  return [
    `The job works on branch ${name}: read each repo in the folder given here, and never write in it.`,
    ...folderLines(workspace, destination),
  ].join('\n');
}

const checkedOutNote = (name: string, where: string) =>
  `${name} is already checked out in ${where}: the work lands there`;

const isOwnFolder = (workspace: Workspace, folder: string) =>
  strictlyInside(folder, realPath(destinationFolders(workspace)));

/** Where a destination not taken yet would land, in the repos where its branch is checked out. */
export function proposedDestinationNote(
  workspace: Workspace,
  { name, repos }: DestinationInput,
): string | undefined {
  const notes = workspace.repos
    .filter((repo, at) =>
      repos ? repos.some((one) => one === repo.name || resolve(one) === repo.path) : at === 0,
    )
    .flatMap((repo) => {
      try {
        const { folder } = destinationRead(repo.path, { name });
        if (!folder || isOwnFolder(workspace, folder)) return [];
        const main = folder === topLevel(repo.path);
        return [checkedOutNote(name, main ? `the main folder of ${repo.name}` : folder)];
      } catch {
        return [];
      }
    });
  return notes.length ? notes.join('. ') : undefined;
}

/** The job's destination as a client shows it: where the work of each repo it took lands. */
export function destinationView(
  workspace: Workspace | null | undefined,
  destination: Destination,
): DestinationView {
  const { name } = destination;
  const places: string[] = [];
  const notes: string[] = [];
  for (const repo of workspace?.repos ?? []) {
    if (!destination.starts[repo.path]) continue;
    try {
      const { folder } = destinationRead(repo.path, destination);
      if (!folder) {
        places.push(`${repo.name} · no folder yet`);
      } else if (folder === topLevel(repo.path)) {
        places.push(`${repo.name} · main folder`);
        notes.push(checkedOutNote(name, `the main folder of ${repo.name}`));
      } else if (isOwnFolder(workspace!, folder)) {
        places.push(`${repo.name} · its own worktree`);
      } else {
        places.push(`${repo.name} · ${folder}`);
        notes.push(checkedOutNote(name, folder));
      }
    } catch {
      places.push(`${repo.name} · not readable`);
    }
  }
  return {
    label: name,
    ...(places.length ? { place: places.join(', ') } : {}),
    ...(notes.length ? { note: notes.join('. ') } : {}),
  };
}

// An apply not prepared yet has no ref of its own.
function branchAimed(carnet: Carnet, apply: number): string | undefined {
  const agent = carnet.agents.byId(carnet.applies.agentId(apply)!);
  if (agent?.job == null || deliverOf(agent)?.target !== 'task') return undefined;
  return destinationOf(carnet.jobs.require(agent.session, agent.job))?.name;
}

/** What to show in place of a folder the work of a destination is applied in. */
export function destinationLabel(
  carnet: Carnet,
  folder: string,
  applies: readonly number[],
): string | undefined {
  for (const id of applies) {
    const data = carnet.applies.providerData(id, folder) as { ref?: string } | undefined;
    const branch = data?.ref?.replace('refs/heads/', '') ?? branchAimed(carnet, id);
    if (!branch) continue;
    const repo = repoOfFolder(carnet.workspace, folder)?.name ?? basename(folder);
    return `${repo} on ${branch}`;
  }
  return undefined;
}

/** What a target on the session's own code means for a job with a destination. */
export function destinationTarget(
  workspace: Workspace | null | undefined,
  destination: Destination,
  range: string | null,
): string {
  const what = range ? `commits ${range}` : 'the uncommitted changes';
  return [
    `target main, ${what}: run git in the folder of the job's destination, which replaces the main repo of your contract.`,
    ...folderLines(workspace, destination),
  ].join('\n');
}

/** Whether a write in this folder changes what a job with this destination starts from. */
export function destinationTouches(
  workspace: Workspace | null | undefined,
  destination: Destination,
  folder: string,
): boolean {
  const real = realPath(folder);
  return (workspace?.repos ?? []).some((repo) => {
    // A repo the job has yet to take is read in its main folder.
    let read = destination.starts[repo.path] ? undefined : repo.path;
    try {
      read = destinationRead(repo.path, destination).folder ?? read;
    } catch {
      // Gone, or no git repo: no folder of it holds the branch.
      read = repo.path;
    }
    return !!read && realPath(read) === real;
  });
}

/** The folders a job's destination is read in, made where none has the branch checked out. */
export function readFolders(
  carnet: Carnet,
  session: string,
  job: number,
  destination: Destination,
): { repo: string; path: string }[] {
  return (carnet.workspace?.repos ?? [])
    .filter((repo) => destination.starts[repo.path])
    .map((repo) => ({
      repo: repo.path,
      path: destinationFolder(carnet, repo.path, destination).path,
    }));
}

/** The workspace repo a folder belongs to, wherever it is. */
export function repoOfFolder(
  workspace: Workspace | null | undefined,
  folder: string,
): Workspace['repos'][number] | undefined {
  const repos = workspace?.repos ?? [];
  const real = realPath(folder);
  const main = repos.find((repo) => realPath(repo.path) === real);
  if (main) return main;
  try {
    const common = commonDirectory(folder);
    return repos.find((repo) => commonDirectory(repo.path) === common);
  } catch {
    return undefined;
  }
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

export function namedRepo(workspace: Workspace, repo: string): string {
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
    ? input.repos.map((repo) => namedRepo(workspace, repo))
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
  const created = [
    ...(held.made ?? []),
    ...found.filter((one) => one.missing).map((one) => one.repo),
  ];
  return {
    destination: {
      name: held.name,
      ...(held.from === undefined ? {} : { from: held.from }),
      starts: { ...held.starts, ...starts },
      ...(created.length ? { made: created } : {}),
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

// Another folder would leave applied work behind, uncommitted, and keep its folder off the branch.
function refuseLeftWork(carnet: Carnet, repo: string, name: string) {
  const common = commonDirectory(repo);
  for (const { repo: folder, stack, queue } of carnet.applies.status()) {
    if (!exists(folder) || commonDirectory(folder) !== common) continue;
    if (branchOf(folder) === name) continue;
    if (!git(folder, ['status', '--porcelain', '--untracked-files=normal']).trim()) continue;
    for (const apply of [...stack, ...queue]) {
      const written =
        apply.state === 'applying' ||
        apply.state === 'applied' ||
        // A failed check leaves its changes in place.
        !!apply.blocked?.some((block) => block.repo === folder && block.cause === 'check');
      const data = carnet.applies.providerData(apply.id, folder) as { ref?: string } | undefined;
      if (!written || data?.ref !== `refs/heads/${name}`) continue;
      const { job, session } = carnet.agents.byId(carnet.applies.agentId(apply.id)!)!;
      const title = carnet.jobs.require(session, job!).title;
      const underWay = underWayIn(folder);
      const state =
        underWay?.branch === name
          ? midway(folder, underWay).replace(folder, `${folder}, which`)
          : `${folder}, which left ${name}: check ${name} out there again`;
      refuse(
        `${apply.agent} of job ${title} has applied, uncommitted work in ${state}, then commit that work or take it back`,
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

// The records of folders gone midway that stand in the way of a new folder for the branch.
function leftUnderWay(repo: string, trees: readonly Worktree[], name: string): Worktree[] {
  const mine = trees.filter(
    (tree) => tree.underWay && (tree.branch === name || tree.underWay.branch === name),
  );
  const open = mine.find((tree) => tree.underWay!.branch === name && present(tree.path));
  if (open) refuse(midway(open.path, open.underWay!));
  const left = mine.filter((tree) => !present(tree.path));
  for (const { path, locked, underWay } of left) {
    const kept = locked
      ? `${path} is missing and locked, ${middleOf(underWay!)}: bring it back and end the ${underWay!.operation} there, or unlock it (git -C ${repo} worktree unlock ${path})`
      : goneKept(repo, path, underWay!);
    if (kept) refuse(kept);
  }
  return left;
}

/**
 * The folder that has the destination's branch checked out in this repo, made when none does. The
 * branch is one the job has taken there.
 */
export function destinationFolder(
  carnet: Carnet,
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
    refuseLeftWork(carnet, repo, name);
    const trees = listWorktrees(repo);
    const left = leftUnderWay(repo, trees, name);
    const holder = trees.find((tree) => tree.branch === name);
    if (holder && exists(holder.path) && !left.includes(holder)) {
      const path = topLevel(holder.path);
      return { path, place: folderPlace(repo, path, false), discard: () => {} };
    }
    const leaf = `${basename(repo)}-${name.replace(/[^A-Za-z0-9._-]+/g, '-')}-${worktreeSuffix()}`;
    const target = holder?.path ?? join(destinationFolders(workspace), leaf);
    refuseOutsideCopy(
      outsideCopy(carnet, 'the repo', repo) ?? outsideCopy(carnet, 'the folder', target),
    );
    for (const { path } of left) dropRecord(repo, path);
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
