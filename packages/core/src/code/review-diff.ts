import { agentAccess, type Agent, deliverablesOf, type ProviderData } from '@rucher/carnet';
import { mainTargetRange, skipsApply } from '@rucher/carnet';
import { type ApplyEntry, RucherError } from '@rucher/protocol';
import {
  exists,
  mkdir,
  readdir,
  realPath,
  rename,
  reviewTargetDirectory,
  rm,
  stat,
  temporaryFolder,
  writeFile,
  writeFileAtomic,
} from '@rucher/system';
import type { Carnet } from '../carnet.ts';
import { type PreparedTarget, TARGET_DATA, TARGET_TEXT } from '../review-target.ts';
import { ApplyRefusal } from '../apply-provider.ts';
import { type Change, type Entry, Git, indexInfo, syncGit } from './apply-git.ts';
import { destinationOf, destinationRead, repoOfFolder } from './destination.ts';

interface Repo {
  name: string;
  path: string;
}

interface Step {
  agent: string;
  before: string;
  after: string;
}

export interface ReviewRead {
  target: string;
  repos?: readonly string[] | undefined;
  // Where the job delivers, when not the main folders: a range is read there.
  destination?: ProviderData | null | undefined;
}

export interface ReviewRequest extends ReviewRead {
  session: string;
  job: number;
  // The agent already there that is to read it.
  reader?: number | undefined;
}

const RANGE = /^(.*?)(\.\.\.?)(.*)$/;
// Stands for the folder the patches end up in, unknown while they are written.
const FOLDER = '<review-folder>';
const STAGING = '.staging-';

const same = (a: Entry | undefined, b: Entry | undefined) =>
  a === b || (a !== undefined && b !== undefined && a.mode === b.mode && a.oid === b.oid);

const DIFF = ['diff', '--no-color', '--no-ext-diff', '--no-textconv'];

async function commitOf(git: Git, ref: string): Promise<string | undefined> {
  const args = ['rev-parse', '--verify', '-q', '--end-of-options', `${ref}^{commit}`];
  const found = await git.run(args, { accept: [1, 128] });
  return found.status === 0 ? found.stdout.toString('utf8').trim() : undefined;
}

// What `commit` holds at these paths, without listing the rest of its tree.
async function entriesAt(git: Git, commit: string, paths: readonly string[]) {
  const wanted = new Set(paths);
  const found = new Map<string, Entry>();
  for (let start = 0; start < paths.length; start += 200) {
    const batch = paths.slice(start, start + 200);
    const args = ['--literal-pathspecs', 'ls-tree', '-r', '-z', '--full-tree', commit, '--'];
    const listed = (await git.run([...args, ...batch])).stdout.toString('utf8').split('\0');
    for (const line of listed.filter(Boolean)) {
      const tab = line.indexOf('\t');
      const path = line.slice(tab + 1);
      if (!wanted.has(path)) continue;
      const [mode, , oid] = line.slice(0, tab).split(' ') as string[];
      found.set(path, { mode: mode!, oid: oid! });
    }
  }
  return found;
}

// The lines a change adds and removes, wherever they are in the file, byte for byte.
async function linesOf(git: Git, before: string, after: string, path: string): Promise<string> {
  const args = [...DIFF, '-U0', '--no-renames', before, after, '--', `:(literal)${path}`];
  const found = (await git.run(args)).stdout.toString('latin1');
  const hunks = found.indexOf('\n@@');
  if (hunks < 0) return found.includes('\nBinary ') ? 'binary' : '';
  return found
    .slice(hunks)
    .split('\n')
    .filter((line) => line.startsWith('+') || line.startsWith('-'))
    .join('\n');
}

/**
 * The changes of these applies alone, put one after the other on what the first was made on. A file
 * whose change cannot be told apart from what happened between them is left out, to be read apply by
 * apply.
 */
async function replay(git: Git, steps: readonly Step[]) {
  const folder = temporaryFolder('rucher-index-');
  const index = `${folder}/index`;
  const base = steps[0]!.before;
  const apart = new Set<string>();
  const last = new Map<string, Entry | undefined>();
  const set = async (entries: readonly { path: string; entry: Entry | undefined }[]) => {
    const input = indexInfo(entries, base);
    await git.run(['update-index', '-z', '--index-info'], { index, input });
  };
  const written = async (parent: string) =>
    git.commit(await git.text(['write-tree'], { index }), parent);
  try {
    await git.run(['read-tree', base], { index });
    let whole = base;
    for (const { before, after } of steps) {
      const changes = await git.changes(before, after);
      const paths = changes.map((change) => change.path);
      const now = await entriesAt(git, whole, paths);
      const clean: { path: string; entry: Entry | undefined }[] = [];
      const moved: Change[] = [];
      for (const change of changes) {
        const { path, from, to } = change;
        last.set(path, to);
        if (apart.has(path)) continue;
        if (same(now.get(path), from)) clean.push({ path, entry: to });
        else moved.push(change);
      }
      if (moved.length) {
        const merged = await git.merge(before, whole, after);
        const result = await entriesAt(git, merged.tree, paths);
        await set(moved.map(({ path }) => ({ path, entry: result.get(path) })));
        const candidate = await written(whole);
        const conflicted = new Set(merged.conflict?.files);
        for (const { path, from, to } of moved) {
          const alike =
            !conflicted.has(path) &&
            (from?.mode === to?.mode || result.get(path)?.mode === to?.mode) &&
            (await linesOf(git, before, after, path)) ===
              (await linesOf(git, whole, candidate, path));
          if (alike) continue;
          apart.add(path);
          clean.push({ path, entry: now.get(path) });
        }
      }
      await set(clean);
      whole = await written(whole);
    }
    if (apart.size) {
      const start = await entriesAt(git, base, [...apart]);
      await set([...apart].map((path) => ({ path, entry: start.get(path) })));
      whole = await written(whole);
    }
    return { base, whole, apart: [...apart].sort(), last };
  } finally {
    rm(folder, { recursive: true, force: true });
  }
}

interface Written {
  folder: string;
  text: string[];
  notes: string[];
  repos: string[];
  signal?: AbortSignal | undefined;
}

// Git writes the patch itself: its size and encoding are then of no concern. False when empty.
async function writePatch(git: Git, out: Written, name: string, args: readonly string[]) {
  const path = `${out.folder}/${name}`;
  await git.run([...DIFF, `--output=${path}`, ...args, '--']);
  if (stat(path)?.size) return true;
  rm(path, { force: true });
  return false;
}

const named = (name: string) => `${FOLDER}/${name}`;

// The applies of a repo as the provider kept them, those whose objects are gone noted instead.
async function stepsOf(
  carnet: Carnet,
  git: Git,
  repo: string,
  applies: readonly ApplyEntry[],
  notes: string[],
): Promise<Step[]> {
  const steps: Step[] = [];
  for (const entry of applies) {
    const data = carnet.applies.providerData(entry.id, repo) as
      | { before?: string; after?: string }
      | undefined;
    const { before, after } = data ?? {};
    if (before && after && (await commitOf(git, before)) && (await commitOf(git, after))) {
      steps.push({ agent: entry.agent, before, after });
      continue;
    }
    const files = entry.repos.find((one) => one.repo === repo)?.files ?? [];
    notes.push(
      `An apply of ${entry.agent} cannot be shown, git no longer holds it: ${files.join(', ') || 'files unknown'}`,
    );
  }
  return steps;
}

// Writes the patches of these applies; `read` says whether there is something in them.
async function writeApplies(
  out: Written,
  git: Git,
  steps: readonly Step[],
  name: string,
  label: string,
) {
  const replayed = await replay(git, steps);
  const { base, whole, apart } = replayed;
  const combined = await writePatch(git, out, `${name}.patch`, ['-M', base, whole]);
  if (combined) out.text.push(`  ${label}: ${named(`${name}.patch`)}`);
  if (apart.length) {
    const literal = apart.map((path) => `:(literal)${path}`);
    const parts: Uint8Array[] = [];
    for (const { agent, before, after } of steps) {
      const args = [...DIFF, '--no-renames', before, after, '--', ...literal];
      const found = (await git.run(args)).stdout;
      if (found.length) parts.push(Buffer.from(`# apply of ${agent}\n`), found, Buffer.from('\n'));
    }
    writeFile(`${out.folder}/${name}-apart.patch`, Buffer.concat(parts));
    out.text.push(`  apply by apply, for ${apart.join(', ')}: ${named(`${name}-apart.patch`)}`);
    out.notes.push(
      `Changes that are not these applies' own lie between them in ${apart.join(', ')}: their combined change cannot be told apart, so each apply is shown on its own, and a removed line may be someone else's`,
    );
  }
  return { ...replayed, read: combined || apart.length > 0 };
}

// What the patches of these applies do not say of the checkout.
async function applyNotes(
  out: Written,
  git: Git,
  name: string,
  applies: readonly ApplyEntry[],
  last: ReadonlyMap<string, Entry | undefined>,
): Promise<void> {
  const paths = [...last.keys()];
  try {
    const now = await entriesAt(git, await git.snapshot(paths), paths);
    const changed = paths.filter((path) => !same(now.get(path), last.get(path))).sort();
    if (changed.length) {
      out.notes.push(
        `${name} now holds something else than was applied in ${changed.join(', ')} (changed, taken back or committed differently since): the patches show what was applied`,
      );
    }
  } catch (error) {
    if (!(error instanceof ApplyRefusal)) throw error;
    out.notes.push(`${name} could not be compared with what was applied: ${error.lines[0]}`);
  }
  for (const entry of applies) {
    const left = entry.repos.find((one) => realPath(one.repo) === realPath(git.path))?.unwritten;
    if (left?.length) {
      out.notes.push(
        `The version of ${entry.agent} was left out of ${left.join(', ')}: it is not in the patches`,
      );
    }
    if (entry.flags?.includes('conflicts')) {
      out.notes.push(
        `${entry.agent} was applied with conflict markers in ${name}: the patches show them as applied; read the files to see whether they were resolved since`,
      );
    }
  }
}

function workspaceRepos(carnet: Carnet): Repo[] {
  return (carnet.workspace?.repos ?? []).map(({ name, path }) => ({ name, path }));
}

const nameOf = (carnet: Carnet, folder: string) =>
  repoOfFolder(carnet.workspace, folder)?.name ?? folder;

function left(carnet: Carnet, request: ReviewRequest, applies: readonly ApplyEntry[]) {
  const { session, job, reader } = request;
  const notes: string[] = [];
  // By id: a name is taken again once its agent is closed.
  const written = new Set(
    applies
      .filter(({ state }) => state === 'applied' || state === 'committed')
      .map(({ id }) => carnet.applies.agentId(id)),
  );
  for (const { agent, state } of applies) {
    if (state === 'unapplied') {
      notes.push(`An apply of ${agent} was taken back: that one is not in the diff`);
    } else if (state !== 'applied' && state !== 'committed' && state !== 'cancelled') {
      notes.push(`An apply of ${agent} is still ${state}: not in the diff`);
    }
  }
  const agents = carnet.agents
    .list(session, { includeClosed: true })
    .filter((one) => one.job === job && one.id !== reader);
  const applied = (one: Agent) => written.has(one.id);
  for (const agent of agents) {
    if (agent.role === 'orchestrator' || !deliverablesOf(agent).includes('changes')) continue;
    if (!agent.isolatedSpace) {
      if (agentAccess(agent) !== 'read-only') {
        notes.push(
          `${agent.name} writes in the checkout itself: its changes cannot be told apart and are not in the diff`,
        );
      }
      continue;
    }
    if (applied(agent) || agent.nothingToApply) continue;
    // Its space went on with another agent, whose apply holds the work.
    if (agents.some((other) => applied(other) && other.isolatedSpace === agent.isolatedSpace)) {
      continue;
    }
    notes.push(
      skipsApply(agent)
        ? `${agent.name} delivers apart from the checkout: its work is not in the diff`
        : `${agent.name} has no applied work: nothing of it is in the diff`,
    );
  }
  return [...new Set(notes)];
}

async function jobTarget(carnet: Carnet, out: Written, request: ReviewRequest) {
  const { session, job } = request;
  const applies = carnet.applies.ofJob(session, job);
  const written = applies.filter(({ state }) => state === 'applied' || state === 'committed');
  out.text.push(
    `target: the whole job (job ${job}): what the applies of its agents wrote, and nothing else.`,
  );
  const repos = [...new Set(written.flatMap((entry) => entry.repos.map(({ repo }) => repo)))];
  for (const repo of repos.sort()) {
    const git = new Git(repo, carnet.env, out.signal);
    const own = written.filter((entry) => entry.repos.some((one) => one.repo === repo));
    const steps: Step[] = [];
    for (const step of await stepsOf(carnet, git, repo, own, out.notes)) {
      if ((await git.changes(step.before, step.after)).length) steps.push(step);
    }
    if (!steps.length) continue;
    const name = nameOf(carnet, repo);
    out.text.push(`repo ${name} (${repo})`);
    const slug = name.replaceAll(/[^\w.-]/g, '-');
    // Two folders of one repo are read apart.
    const file = out.repos.includes(name) ? `${slug}-${out.repos.length}` : slug;
    const { read, last } = await writeApplies(out, git, steps, file, 'diff');
    if (read) out.repos.push(name);
    await applyNotes(out, git, name, own, last);
  }
  if (!out.repos.length) out.text.push('Nothing of the job is applied in any repo.');
  out.notes.push(...left(carnet, request, applies));
}

interface Range {
  repo: Repo;
  range: string;
  from: string;
  to: string;
  dots: string;
  // Whether its end is what the checkout is on.
  current: boolean;
  // The checkout it is read in; none while nothing has the destination checked out.
  folder: string | undefined;
}

const refuse = (message: string): never => {
  throw new RucherError('INVALID_TARGET', message);
};

// The repo the range is about, with both ends resolved. Only asks git about refs: it is quick.
function rangeOf(carnet: Carnet, { target, repos, destination: aim }: ReviewRead): Range {
  const destination = aim ? destinationOf({ destination: aim }) : undefined;
  const range = mainTargetRange(target)!;
  const found = RANGE.exec(range!);
  if (!found) return refuse(`${target} is no range: write main:<from>..<to>`);
  const [, start = '', dots = '', end = ''] = found;
  const ends = [start || 'HEAD', end || 'HEAD'];
  if (ends.some((ref) => ref.startsWith('-'))) refuse(`${target} is no range of commits`);
  if ((repos?.length ?? 0) > 1) refuse(`a range is read in one repo: ${target} names several`);
  const all = workspaceRepos(carnet);
  const named = repos?.[0];
  if (named && !all.some(({ name }) => name === named)) refuse(`there is no repo ${named} here`);
  const candidates = named ? all.filter(({ name }) => name === named) : all;
  if (!candidates.length) refuse(`${target} cannot be read: the workspace has no repo`);
  const resolved = candidates.map((repo) => {
    const read = destination && destinationRead(repo.path, destination);
    const folder = read ? read.folder : repo.path;
    const git = syncGit(folder ?? repo.path, carnet.env);
    // Outside its folder, HEAD is the destination's and not what the repo has checked out.
    const refs = folder ? ends : ends.map((ref) => ref.replace(/^(HEAD|@)(?=$|[~^])/, read!.head));
    const commits = refs.map((ref) => {
      // The reflog of HEAD is that of the folder: none stands for it.
      if (!folder && /^(HEAD|@)?@\{/.test(ref)) return undefined;
      const args = ['rev-parse', '--verify', '-q', '--end-of-options', `${ref}^{commit}`];
      const found = git(args, { accept: [1, 128] });
      return found.status === 0 ? found.stdout.trim() : undefined;
    });
    return { repo, git, commits, folder };
  });
  const known = resolved.filter(({ commits }) => commits.every(Boolean));
  if (!known.length) {
    const unknown = ends.filter((_, at) => resolved.every(({ commits }) => !commits[at]));
    const where = candidates.map(({ name }) => name).join(', ');
    refuse(`git does not know ${unknown.join(' nor ') || range} in ${where}`);
  }
  if (known.length > 1) {
    const names = known.map(({ repo }) => repo.name).join(', ');
    refuse(`${range} is in several repos (${names}): name one with repos: [<name>]`);
  }
  const [{ repo, git, commits, folder }] = known as [(typeof known)[number]];
  let current = false;
  if (folder) {
    // Not a flag: checked above.
    const symbolic = git(['rev-parse', '--symbolic-full-name', ends[1]!]).stdout.trim();
    const head = git(['symbolic-ref', '-q', 'HEAD'], { accept: [1] }).stdout.trim();
    current = ends[1] === 'HEAD' || (!!head && symbolic === head);
  }
  return { repo, range: range!, from: commits[0]!, to: commits[1]!, dots, current, folder };
}

function stackOf(carnet: Carnet, repo: string) {
  const real = realPath(repo);
  return carnet.applies
    .status()
    .filter((one) => realPath(one.repo) === real)
    .flatMap((one) => one.stack.map((entry) => ({ entry, repo: one.repo })));
}

/** Why this range cannot be reviewed; undefined when it can. */
export function rangeProblem(carnet: Carnet, read: ReviewRead): string | undefined {
  try {
    const { repo, range, from, to, dots, current, folder = repo.path } = rangeOf(carnet, read);
    const args = ['diff', '--quiet', '--no-ext-diff', `${from}${dots}${to}`, '--'];
    if (syncGit(folder, carnet.env)(args, { accept: [1] }).status === 1) return undefined;
    if (current && stackOf(carnet, folder).length) return undefined;
    return `${range} is empty in ${repo.name}: there is nothing to review`;
  } catch (error) {
    if (error instanceof RucherError || error instanceof ApplyRefusal) return error.message;
    throw error;
  }
}

async function mainTarget(carnet: Carnet, out: Written, read: ReviewRead) {
  const problem = rangeProblem(carnet, read);
  if (problem) refuse(problem);
  const { repo, range, from, to, dots, current, folder = repo.path } = rangeOf(carnet, read);
  const git = new Git(folder, carnet.env, out.signal);
  out.text.push(`target main, commits ${range}, in repo ${repo.name} (${folder})`);
  const content = await writePatch(git, out, 'range.patch', ['-M', `${from}${dots}${to}`]);
  if (content) {
    out.text.push(
      `  what git says for the range: ${named('range.patch')}`,
      `  (git -C ${folder} diff ${from}${dots}${to})`,
    );
  } else out.text.push('  The range itself holds no change.');
  let uncommitted = false;
  if (current) {
    const own = stackOf(carnet, folder);
    const steps: Step[] = [];
    for (const { entry, repo: written } of own) {
      steps.push(...(await stepsOf(carnet, git, written, [entry], out.notes)));
    }
    if (steps.length) {
      const label = 'applied and not committed, no part of the range';
      const applied = await writeApplies(out, git, steps, 'uncommitted', label);
      uncommitted = applied.read;
      const entries = own.map(({ entry }) => entry);
      await applyNotes(out, git, repo.name, entries, applied.last);
    }
    if (await git.text(['status', '--porcelain', '--untracked-files=normal'])) {
      out.notes.push(
        `${repo.name} has uncommitted changes: only those Rucher applied are shown, any other is left out`,
      );
    }
  }
  if (content || uncommitted) out.repos.push(repo.name);
}

/** What the patches were made from: they are stale once it differs. */
export function targetStamp(
  carnet: Carnet,
  { session, job, target }: Pick<ReviewRequest, 'session' | 'job' | 'target'>,
): string {
  const applies =
    target === 'job'
      ? carnet.applies.ofJob(session, job)
      : carnet.applies.status().flatMap((one) => one.stack);
  return JSON.stringify(applies.map(({ id, state }) => [id, state]));
}

const stagingRoot = (runDirectory: string) => `${runDirectory}/targets`;

/** Drops what a stopped server was still writing. */
export function removeStaging({ runDirectory }: { runDirectory: string }): void {
  const root = stagingRoot(runDirectory);
  if (!exists(root)) return;
  for (const name of readdir(root)) {
    if (name.startsWith(STAGING)) rm(`${root}/${name}`, { recursive: true, force: true });
  }
}

/**
 * Writes what an agent is to read for a target that names no agent: patches and a short text naming
 * them, in a folder of its own until an agent takes it.
 */
export async function prepareReviewTarget(
  carnet: Carnet,
  request: ReviewRequest,
  signal?: AbortSignal,
): Promise<PreparedTarget> {
  const workspace = carnet.workspace ?? refuse('a review of the whole needs a workspace');
  const stamp = targetStamp(carnet, request);
  const name = `${STAGING}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const folder = `${stagingRoot(workspace.runDirectory)}/${name}`;
  mkdir(folder, { recursive: true });
  const discard = () => rm(folder, { recursive: true, force: true });
  const out: Written = { folder, text: [], notes: [], repos: [], signal };
  try {
    if (request.target === 'job') await jobTarget(carnet, out, request);
    else {
      const held = carnet.jobs.require(request.session, request.job).destination;
      await mainTarget(carnet, out, { ...request, destination: held });
    }
  } catch (error) {
    discard();
    if (error instanceof ApplyRefusal) throw new RucherError('COMMAND_FAILED', error.message);
    throw error;
  }
  if (out.notes.length) {
    out.text.push('notes, to weigh before the diff:', ...out.notes.map((note) => `- ${note}`));
  }
  if (out.repos.length) out.text.push('Read the patches: the checkout may hold more.');
  const text = `${out.text.join('\n')}\n`;
  const data = JSON.stringify({ repos: [...new Set(out.repos)] });
  return {
    stamp,
    at: Date.now(),
    discard,
    place(agentId) {
      const directory = reviewTargetDirectory(workspace, agentId);
      rm(directory, { recursive: true, force: true });
      rename(folder, directory);
      writeFileAtomic(`${directory}/${TARGET_DATA}`, data);
      writeFileAtomic(`${directory}/${TARGET_TEXT}`, text.replaceAll(FOLDER, directory));
    },
  };
}
