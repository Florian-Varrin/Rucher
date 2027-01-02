import { type DestinationInput, RucherError } from '@rucher/protocol';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { type Agent, deliverOf, type ProviderData } from '@rucher/carnet';
import { baseCommitOf } from '@rucher/render';
import {
  exists,
  git,
  realPath,
  strictlyInside,
  SystemError,
  worktreesDirectory,
} from '@rucher/system';
import type { Carnet } from '../carnet.ts';
import type { Aim, Retargeted, WorkspaceProvider } from '../workspace-provider.ts';
import { ApplyRefusal } from '../apply-provider.ts';
import { outsideCopy, refuseOutsideCopy } from '../data-home.ts';
import { Git, integratedCommit, SNAPSHOT_EMAIL } from './apply-git.ts';
import { resolveFor } from './deliver.ts';
import {
  destinationFolder,
  destinationLabel,
  destinationOf,
  destinationRead,
  destinationTarget,
  destinationText,
  destinationTouches,
  destinationView,
  namedRepo,
  proposedDestinationNote,
  readFolders,
  repoOfFolder,
  requireAt,
  startProblem,
  takeDestination,
  takeIn,
} from './destination.ts';
import { holdsSnapshot, mainBranch } from './git-branches.ts';
import { listWorktrees, releaseDestination, type Worktree } from './git-clean.ts';
import {
  sessionLabel,
  branchPrefix,
  integratedRequired,
  worktreePlaceFor,
  worktreeRequired,
  worktreeCommandFor,
} from './worktree-name.ts';
import { sameReason } from './same-reason.ts';
import { filesLeftOut } from '../apply-choices.ts';
import { guarded, type Space, spacesOf, workNotIn } from './work-in.ts';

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
  if (error instanceof ApplyRefusal) {
    throw new RucherError(
      'COMMAND_FAILED',
      `The worktree cannot start from the checkout as it is. ${error.lines.join(' ')}`,
    );
  }
  if (error instanceof SystemError) throw new RucherError('COMMAND_FAILED', error.message);
  throw error;
}

// The server has no main to run git for it: it makes the worktree the main would have made, with
// the same branch and place, from the main checkout's HEAD unless a base is given. `integrated`
// starts it from what the checkout holds instead, committed or not.
export function createAgentWorktree(
  carnet: Carnet,
  session: string,
  input: {
    name: string;
    kind: string;
    baseCommit?: string | undefined;
    repo?: string | undefined;
    integrated?: boolean | undefined;
    // The folder of the repo it starts from, when not the main one.
    from?: string | undefined;
  },
): AgentWorktree {
  const repo = worktreeRepo(carnet, session, input.name, input.kind, input.repo);
  const { branch, path } = worktreePlaceFor(carnet, session, input.name);
  refuseOutsideCopy(outsideCopy(carnet, `the worktree of ${input.name}`, path));
  try {
    const source = input.from ?? repo;
    const start =
      input.baseCommit ?? (input.integrated ? integratedCommit(source, carnet.env) : 'HEAD');
    const base = git(source, ['rev-parse', '--verify', `${start}^{commit}`]).trim();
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

// A base named after HEAD moves with the worktree, so it proves nothing.
const movesWithHead = (base: string) => /^(HEAD|@)($|[~^@{])/.test(base);

function worktreeBaseCodes(agent: Agent): string[] {
  return spacesOf(agent).flatMap(({ path, baseCommit }) => {
    // A name may have moved since the worktree was made.
    if (!baseCommit || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(baseCommit)) return [];
    try {
      return [git(path, ['rev-parse', '--verify', `${baseCommit}^{tree}`]).trim()];
    } catch {
      return [];
    }
  });
}

function repoName(worktree: string): string {
  try {
    const common = git(worktree, ['rev-parse', '--git-common-dir']).trim();
    return basename(dirname(resolve(worktree, common)));
  } catch {
    return basename(worktree);
  }
}

function pathInWorktree(agent: Agent, folder: string): string {
  const spaces = spacesOf(agent);
  for (const { path } of spaces) {
    const inside = relative(path, folder);
    if (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)) {
      return spaces.length > 1 ? join(repoName(path), inside) : inside || '.';
    }
  }
  return folder;
}

export function worktreeAtBase(agent: Agent): boolean {
  const base = baseCommitOf(agent);
  if (!agent.isolatedSpace || !base || movesWithHead(base)) return false;
  try {
    const [head, commit] = git(agent.isolatedSpace, ['rev-parse', 'HEAD', `${base}^{commit}`])
      .trim()
      .split('\n');
    return head === commit;
  } catch {
    return false;
  }
}

// No uncommitted change, no untracked file, no commit past its base.
export function worktreeUnchanged(agent: Agent): boolean {
  if (!agent.isolatedSpace) return false;
  // Handed the repo's version where its own shows in no marker: only its apply tells what it kept.
  const { unmarked, spaces } = (agent.providerData ?? {}) as {
    unmarked?: object;
    spaces?: { unmarked?: object }[];
  };
  const pending = [unmarked, ...(spaces ?? []).map((space) => space.unmarked)];
  if (pending.some((files) => files && Object.keys(files).length)) return false;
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

// A folder of another repo, or an ignored one, holds code its tree leaves out.
async function partOf(worktree: Git, folder: string): Promise<boolean> {
  const root = realPath(worktree.path);
  const path = realPath(folder);
  if (path === root) return true;
  if (!strictlyInside(path, root)) return false;
  // 1 says it is not ignored.
  const { status } = await worktree.run(['check-ignore', '-q', path], { accept: [1] });
  return status === 1;
}

async function worktreeCode(
  agent: Agent,
  folders: readonly string[],
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    for (const { path } of spacesOf(agent)) {
      const worktree = new Git(path, env, signal);
      const parts = await Promise.all(folders.map((folder) => partOf(worktree, folder)));
      if (!parts.every(Boolean)) continue;
      const tree = await worktree.text(['rev-parse', `${await worktree.snapshot()}^{tree}`]);
      // A nested repo stands in the tree by its commit alone, whatever its files are.
      const listed = await worktree.run(['ls-tree', '-r', '-z', '--format=%(objectmode)', tree]);
      return listed.stdout.toString('utf8').split('\0').includes('160000') ? undefined : tree;
    }
  } catch {
    return undefined;
  }
}

function removable(carnet: Carnet, space: Space): boolean {
  const root = realPath(worktreesDirectory(carnet.workspace!));
  return strictlyInside(realPath(space.path), root);
}

// Whether its work goes into a checkout, the main one or a destination's.
const appliedInto = (agent: Agent) => ['main', 'task'].includes(deliverOf(agent)?.target ?? '');

// The ref of the destination it delivers to.
function destinationRef(carnet: Carnet, agent: Agent): string | undefined {
  if (deliverOf(agent)?.target !== 'task' || agent.job === null) return undefined;
  const held = destinationOf(carnet.jobs.require(agent.session, agent.job));
  return held && `refs/heads/${held.name}`;
}

/** Why closing a server's agent as committed would lose its work: none of it was applied. */
export function unappliedWork(
  carnet: Carnet,
  agent: Agent,
  commit: string | undefined,
): string | undefined {
  if (!guarded(carnet, agent) || !carnet.workspace || !appliedInto(agent)) {
    return undefined;
  }
  const applies = carnet.applies.ofAgent(agent.id);
  if (applies.some(({ state }) => state === 'applied' || state === 'committed')) return undefined;
  for (const space of spacesOf(agent)) {
    if (!exists(space.path) || !removable(carnet, space)) continue;
    const reason = workNotIn(carnet, agent, space, commit);
    if (reason) return `${reason}. Nothing was deleted, the work is in ${space.path}`;
  }
  return undefined;
}

export function releaseAgentWorktree(
  carnet: Carnet,
  agent: Agent,
  commit?: string,
): string | undefined {
  const said = release(carnet, agent, commit);
  if (!said?.includes('worktree kept') || !guarded(carnet, agent)) return said;
  const left = spacesOf(agent).filter((space) => exists(space.path));
  return `${said} (${left.map((space) => space.path).join(', ')})`;
}

// Once its work is committed on its checkout, its worktrees hold nothing more: only a
// worktree under the run directory goes, and a branch whose work is committed or that has none.
function release(carnet: Carnet, agent: Agent, commit: string | undefined): string | undefined {
  const workspace = carnet.workspace;
  if (!workspace || !agent.isolatedSpace || !appliedInto(agent)) return undefined;
  const applies = carnet.applies.ofAgent(agent.id);
  const spaces = spacesOf(agent);
  if (spaces.some((space) => outsideCopy(carnet, 'the worktree', space.path))) {
    return 'worktree kept: outside this copy';
  }
  const last = applies.at(-1);
  const waiting = applies.some((entry) =>
    ['applied', 'applying', 'queued', 'blocked', 'sent-back'].includes(entry.state),
  );
  const served = guarded(carnet, agent);
  const taken = last?.state === 'committed';
  if (waiting || (last && !taken && !served)) {
    return 'worktree kept: it holds work that is not committed';
  }
  const lost = filesLeftOut(carnet, agent.id);
  if (lost.length) {
    return `worktree kept: work taken back is in neither the commit nor the checkout: ${lost.join(', ')}`;
  }
  // What the last commit of its work took from each space.
  const trees = new Map<string, string>();
  for (const { repo } of last?.repos ?? []) {
    const kept = carnet.applies.providerData(last!.id, repo) as
      | { space?: string; workTree?: string }
      | undefined;
    if (kept?.space && kept.workTree) trees.set(kept.space, kept.workTree);
  }
  const into = destinationRef(carnet, agent);
  const said = spaces.flatMap((space) => {
    const committed = taken ? { tree: trees.get(space.path) } : undefined;
    const refusal = (path: string) => {
      if (committed ? holds(carnet, path, committed.tree) : !served) return undefined;
      const reason = served ? workNotIn(carnet, agent, space, commit) : undefined;
      if (served && !reason) return undefined;
      return committed ? 'it holds more than what was committed' : reason;
    };
    return releaseSpace(carnet, space, committed, refusal, into) ?? [];
  });
  return said.join('; ') || undefined;
}

// Whether the worktree holds exactly this tree.
function holds(carnet: Carnet, path: string, tree: string | undefined): boolean {
  if (!tree) return false;
  try {
    const now = integratedCommit(path, carnet.env);
    return git(path, ['rev-parse', `${now}^{tree}`]).trim() === tree;
  } catch {
    return false;
  }
}

function isAncestor(repo: string, commit: string, of: string): boolean {
  try {
    git(repo, ['merge-base', '--is-ancestor', commit, of]);
    return true;
  } catch {
    return false;
  }
}

// `committed` is given for an agent the server applied: the tree its commit took. `refusal` says why
// the worktree at a path must stay.
function releaseSpace(
  carnet: Carnet,
  space: Space,
  committed: { tree: string | undefined } | undefined,
  refusal: (path: string) => string | undefined,
  // The destination: `git branch -d` only compares a branch with the main folder's.
  into: string | undefined,
): string | undefined {
  const workspace = carnet.workspace!;
  const path = realPath(space.path);
  if (!removable(carnet, space)) return undefined;
  const sharing = carnet.agents
    .isolated()
    .filter((other) => other.open && realPath(other.isolatedSpace) === path)
    .map((other) => other.name);
  if (sharing.length) return `worktree kept: ${sharing.join(', ')} still works in it`;
  const ours = branchPrefix(carnet.env, workspace);
  // With `-d`, git keeps a branch it does not see as merged.
  const remove = (repo: string, branch: string) => {
    const tip = git(repo, ['rev-parse', '--verify', `refs/heads/${branch}`]).trim();
    // A branch still on the snapshot it started from holds no commit of the agent.
    const bare =
      tip === space.baseCommit &&
      git(repo, ['log', '-1', '--format=%ae', tip]).trim() === SNAPSHOT_EMAIL;
    const taken = git(repo, ['rev-parse', `${tip}^{tree}`]).trim() === committed?.tree;
    const held = into !== undefined && isAncestor(repo, tip, into);
    git(repo, ['branch', taken || bare || held ? '-D' : '-d', branch]);
  };
  for (const repo of workspace.repos) {
    let tree: Worktree | undefined;
    try {
      tree = listWorktrees(repo.path).find((candidate) => realPath(candidate.path) === path);
    } catch {
      continue;
    }
    if (!tree) continue;
    if (tree.locked) return 'worktree kept: locked';
    const reason = refusal(tree.path);
    if (reason) return `worktree kept: ${reason}`;
    try {
      git(repo.path, ['worktree', 'remove', '--force', tree.path]);
    } catch (error) {
      return `worktree kept: ${(error as Error).message}`;
    }
    const branch = tree.branch;
    if (!branch?.startsWith(ours)) return 'worktree removed';
    try {
      remove(repo.path, branch);
      return 'worktree and branch removed';
    } catch {
      return `worktree removed, branch ${branch} kept: not merged`;
    }
  }
  // The worktree is gone already, and its branch may be left.
  if (committed && space.branch?.startsWith(ours)) {
    for (const repo of workspace.repos) {
      try {
        remove(repo.path, space.branch);
        return 'branch removed';
      } catch {
        continue;
      }
    }
  }
  return undefined;
}

function aim(
  carnet: Carnet,
  session: string,
  { job, destination }: Parameters<WorkspaceProvider['aim']>[2],
): Aim | undefined {
  const held = job === undefined ? undefined : destinationOf(carnet.jobs.require(session, job));
  if (!held) {
    if (!destination) return undefined;
    const locked = job === undefined ? undefined : aimLock(carnet, session, job);
    if (locked) {
      throw new RucherError(
        'INVALID_INPUT',
        `${locked}: launch in a new job to give it a destination`,
      );
    }
  }
  const taken = destination
    ? takeDestination(carnet, held, destination)
    : { destination: held!, discard: () => {} };
  return {
    name: taken.destination.name,
    job,
    data: taken.destination,
    record(id) {
      carnet.jobs.update(session, id, { destination: this.data });
    },
    discard: () => taken.discard(),
  };
}

// Why the destination of a job can no longer change.
function aimLock(carnet: Carnet, session: string, job: number): string | undefined {
  const placed = carnet.agents
    .list(session, { includeClosed: true })
    .find((agent) => agent.job === job && agent.isolatedSpace);
  if (placed) {
    return destinationOf(carnet.jobs.require(session, job))
      ? `${placed.name} already has a worktree in this job`
      : `${placed.name} already works for the main checkout in this job`;
  }
  return carnet.steps.list(job).length ? `Job ${job} has approved steps` : undefined;
}

function retarget(
  carnet: Carnet,
  session: string,
  job: number,
  input: DestinationInput | undefined,
): Retargeted {
  const held = destinationOf(carnet.jobs.require(session, job));
  const same =
    !!held &&
    input?.name === held.name &&
    (input.from === undefined || held.from === undefined || input.from === held.from);
  const taken = Object.keys(held?.starts ?? {});
  const repos = input?.repos?.map((repo) => namedRepo(carnet.workspace!, repo));
  const dropped = taken.filter((repo) => !same || (repos && !repos.includes(repo)));
  const unchanged = same
    ? !dropped.length && (repos ?? []).every((repo) => held.starts[repo])
    : !held && !input;
  // A branch taken as it was is only said to start there when it does.
  if (same && held.from === undefined && input.from !== undefined) {
    for (const repo of taken.filter((one) => !dropped.includes(one))) {
      requireAt(carnet, repo, held.name, input.from);
    }
  }
  if (unchanged) return { destination: held, changed: false, kept: [] };
  const locked = aimLock(carnet, session, job);
  if (locked) {
    const where = held ? `delivers to ${held.name}` : 'works in the main folder';
    throw new RucherError('INVALID_INPUT', `${locked}: it ${where} to its end`);
  }
  // Cleared first: the job itself must not count as using what it leaves.
  carnet.jobs.update(session, job, { destination: null });
  const readers = carnet.agents
    .list(session)
    .filter((agent) => agent.job === job && agent.status === 'running')
    .map((agent) => agent.name);
  const released = held
    ? releaseDestination(carnet, held, dropped, readers)
    : { kept: [], restore: () => {} };
  let next: ReturnType<typeof takeDestination> | undefined;
  try {
    const left = (repo: string) => !dropped.includes(repo);
    const made = held?.made?.filter(left);
    const keeps = same
      ? {
          ...held,
          starts: Object.fromEntries(Object.entries(held.starts).filter(([repo]) => left(repo))),
          ...(made ? { made } : {}),
        }
      : undefined;
    next =
      input &&
      takeDestination(carnet, keeps, {
        ...input,
        ...(input.repos || !taken.length ? {} : { repos: taken }),
      });
    const destination = next?.destination;
    if (destination) carnet.jobs.update(session, job, { destination });
    return { destination, changed: true, kept: released.kept };
  } catch (error) {
    next?.discard();
    released.restore();
    // A caller may catch this inside its own transaction.
    if (held) carnet.jobs.update(session, job, { destination: held });
    throw error;
  }
}

function aimFolder(carnet: Carnet, aim: ProviderData, space: string): string {
  const destination = destinationOf({ destination: aim })!;
  const repo = repoOfFolder(carnet.workspace, space) ?? carnet.workspace!.repos[0]!;
  const { folder } = destinationRead(repo.path, destination);
  return (
    folder ??
    `a folder of ${repo.name} with ${destination.name} checked out (none has it: make one with git worktree add)`
  );
}

// The destination's folder in this repo, which takes the branch first when it is new to the job.
function aimedFolder(carnet: Carnet, target: Aim, repo: string) {
  const taken = takeIn(carnet, destinationOf({ destination: target.data })!, [repo]);
  try {
    const folder = destinationFolder(carnet, repo, taken.destination);
    target.data = taken.destination;
    return {
      path: folder.path,
      discard: () => {
        folder.discard();
        taken.discard();
      },
    };
  } catch (error) {
    taken.discard();
    throw error;
  }
}

const parsed = (aim: ProviderData) => destinationOf({ destination: aim })!;

export const WORKTREE_PROVIDER: WorkspaceProvider = {
  aim,
  retarget,
  aimMark: (aim) => {
    const { name, from, starts } = destinationOf({ destination: aim })!;
    return createHash('sha256')
      .update(JSON.stringify([name, from, Object.keys(starts).sort()]))
      .digest('hex')
      .slice(0, 16);
  },
  aimView: (workspace, aim) => destinationView(workspace, destinationOf({ destination: aim })!),
  proposedAimNote: proposedDestinationNote,
  aimLabel: destinationLabel,
  aimFolder,
  aimProblem: (carnet, repo, aim) => {
    const destination = parsed(aim);
    const message = startProblem(carnet, repo, destination);
    if (!message) return undefined;
    const start = destination.from ?? destination.name;
    return { message, fix: `name another repo, or create ${start} in ${basename(repo)}` };
  },
  aimNote: (workspace, aim, space) => destinationText(workspace, parsed(aim), space),
  aimTarget: (workspace, aim, range) => destinationTarget(workspace, parsed(aim), range),
  aimFolders: (carnet, session, job, aim) => readFolders(carnet, session, job, parsed(aim)),
  aimTouches: (workspace, aim, folder) => destinationTouches(workspace, parsed(aim), folder),
  sameRefusal: (carnet, session, one, other) =>
    sameReason(one, other, sessionLabel(carnet.sessions.require(session))),
  unapplied: unappliedWork,
  release: releaseAgentWorktree,
  codeOf: worktreeCode,
  baseCodes: worktreeBaseCodes,
  pathInSpace: pathInWorktree,
  unpublishable: (agent) => !!agent.isolatedSpace && holdsSnapshot(agent.isolatedSpace),
  atBase: worktreeAtBase,
  unchanged: worktreeUnchanged,
  needed: (definition) => definition.access[0] === 'isolated',
  delivery: (carnet, definition) =>
    definition.access[0] === 'isolated' && carnet.workspace?.repos.length
      ? resolveFor(carnet, definition, undefined)
      : undefined,
  check: (carnet, session, input) => {
    worktreeRepo(carnet, session, input.name, input.kind, input.repo);
  },
  provide: (carnet, session, input) => {
    const definition = input.definition ?? carnet.kindDefinition(input.kind);
    const { target } = resolveFor(carnet, definition, input.deliver, input.aim?.name);
    const folder =
      input.aim &&
      aimedFolder(
        carnet,
        input.aim,
        worktreeRepo(carnet, session, input.name, input.kind, input.repo),
      );
    let worktree: AgentWorktree;
    try {
      worktree = createAgentWorktree(carnet, session, {
        ...input,
        baseCommit: input.base,
        integrated: input.integrated || target !== 'own',
        from: folder?.path,
      });
    } catch (error) {
      folder?.discard();
      throw error;
    }
    return {
      path: worktree.path,
      data: { baseCommit: worktree.base, branch: worktree.branch },
      discard: () => {
        removeAgentWorktree(worktree);
        folder?.discard();
      },
    };
  },
  required: (carnet, session, input) => {
    const command = (base: string | undefined) =>
      worktreeCommandFor(carnet, session, input.name, base);
    if (carnet.kindDefinition(input.kind).root !== 'verify') {
      return worktreeRequired(input.kind, command(input.base));
    }
    const repo = worktreeRepo(carnet, session, input.name, input.kind, input.repo);
    try {
      const base = input.base ?? integratedCommit(repo, carnet.env);
      return integratedRequired(input.kind, command(base), base);
    } catch (error) {
      failed(error);
    }
  },
};
