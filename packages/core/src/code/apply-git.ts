import { join } from 'node:path';
import {
  copyKeepingTime,
  exists,
  lstat,
  readBytes,
  rm,
  runAsync,
  runCommand,
  temporaryFolder,
} from '@rucher/system';
import { ApplyRefusal, ApplyUntouched } from '../apply-provider.ts';

export interface Entry {
  mode: string;
  oid: string;
}

export interface Change {
  path: string;
  // Undefined when the file is not there.
  from: Entry | undefined;
  to: Entry | undefined;
}

const MINIMUM = [2, 40] as const;

const UNFINISHED = [
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'rebase-merge',
  'rebase-apply',
];

// Variables that point git elsewhere than the repo it is run in.
const REDIRECTS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_PREFIX',
  'GIT_EXTERNAL_DIFF',
  'GIT_DIFF_OPTS',
  'GIT_ATTR_SOURCE',
  'GIT_LITERAL_PATHSPECS',
];

// The user's hooks and settings that would change what is read or written.
const SETTINGS = [
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'core.splitIndex=false',
  'core.safecrlf=false',
  'core.checkStat=default',
  'core.trustctime=true',
  'add.ignoreErrors=false',
  'apply.ignoreWhitespace=no',
  'diff.suppressBlankEmpty=false',
  'merge.conflictStyle=merge',
  'merge.renames=true',
  'merge.renameLimit=7000',
  'merge.directoryRenames=conflict',
  'merge.renormalize=false',
];

const SAID_LINES = 40;

export const SNAPSHOT_EMAIL = 'rucher@localhost';

export function withoutRedirects(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...env };
  for (const name of REDIRECTS) delete clean[name];
  return clean;
}

function gitEnv(env: NodeJS.ProcessEnv, index?: string): NodeJS.ProcessEnv {
  return {
    ...withoutRedirects(env),
    LC_ALL: 'C',
    GIT_TERMINAL_PROMPT: '0',
    // These commits are never the user's, and must not depend on their identity.
    GIT_AUTHOR_NAME: 'Rucher',
    GIT_AUTHOR_EMAIL: SNAPSHOT_EMAIL,
    GIT_COMMITTER_NAME: 'Rucher',
    GIT_COMMITTER_EMAIL: SNAPSHOT_EMAIL,
    ...(index ? { GIT_INDEX_FILE: index } : {}),
  };
}

const settingArgs = (settings: readonly string[]) => settings.flatMap((setting) => ['-c', setting]);

// `like` is any object name of the repo, which gives the length of the null one.
export function indexInfo(
  entries: readonly { path: string; entry: Entry | undefined }[],
  like: string,
): string {
  // Removals first, so a file can take the place of a folder.
  return [...entries]
    .sort((a, b) => Number(!!a.entry) - Number(!!b.entry))
    .map(({ path, entry }) => {
      const what = entry ? `${entry.mode} ${entry.oid}` : `0 ${'0'.repeat(like.length)}`;
      return `${what}\t${path}\0`;
    })
    .join('');
}

/** Git as the apply reads and writes it, for a caller that cannot wait. */
export function syncGit(repo: string, env: NodeJS.ProcessEnv, extra: readonly string[] = []) {
  return (
    args: readonly string[],
    options: { input?: string; index?: string; accept?: readonly number[] } = {},
  ): { status: number; stdout: string } => {
    const result = runCommand('git', [...settingArgs([...SETTINGS, ...extra]), ...args], {
      cwd: repo,
      env: gitEnv(env, options.index),
      input: options.input,
      // A diff or a tree listing: the default cuts off at 1 MB.
      maxBuffer: 256 * 1024 * 1024,
    });
    if (result.status === 0 || options.accept?.includes(result.status!)) {
      return { status: result.status!, stdout: result.stdout };
    }
    const reason = result.stderr.trim() || result.error?.message || `exit ${result.status}`;
    throw new ApplyRefusal([`git ${args[0]} failed in ${repo}`, ...linesOf(reason)]);
  };
}

/**
 * `Git.snapshot` for a caller that cannot wait, and HEAD itself when nothing differs from it.
 */
export function integratedCommit(repo: string, env: NodeJS.ProcessEnv): string {
  const folder = temporaryFolder('rucher-index-');
  const index = join(folder, 'index');
  const git = syncGit(repo, env);
  const run = (args: readonly string[], input?: string, to = index) =>
    git(args, { ...(input === undefined ? {} : { input }), ...(to ? { index: to } : {}) }).stdout;
  const names = (args: readonly string[]) => run(args).split('\0').filter(Boolean);
  try {
    const where = ['rev-parse', '--path-format=absolute', '--git-path', 'index'];
    // Asked with the private index set, git would name that one.
    const real = run(where, undefined, '').trim();
    if (exists(real)) copyKeepingTime(real, index);
    if (names(['ls-files', '-u', '-z']).length) {
      throw new ApplyRefusal([`${repo} has unmerged files: resolve them first`]);
    }
    const marked = names(['ls-files', '-v', '-z'])
      .filter((line) => !line.startsWith('H '))
      .map((line) => `${line.slice(2)}\0`)
      .join('');
    if (marked) {
      for (const flag of ['--no-assume-unchanged', '--no-skip-worktree']) {
        run(['update-index', flag, '-z', '--stdin'], marked);
      }
    }
    run(['add', '-A', '.']);
    const tree = run(['write-tree']).trim();
    const head = run(['rev-parse', '--verify', 'HEAD^{commit}']).trim();
    if (run(['rev-parse', `${head}^{tree}`]).trim() === tree) return head;
    return run(['commit-tree', tree, '-p', head, '-m', 'rucher snapshot']).trim();
  } finally {
    rm(folder, { recursive: true, force: true });
  }
}

export const linesOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean);

// A name git would give back altered cannot be handled safely.
export function fields(output: Buffer): string[] {
  const text = output.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(output)) {
    throw new ApplyRefusal(['A file name is not valid UTF-8']);
  }
  const parts = text.split('\0');
  if (parts.at(-1) === '') parts.pop();
  return parts;
}

interface RunInput {
  input?: Uint8Array | string | undefined;
  index?: string | undefined;
  // Exit codes that are not failures.
  accept?: readonly number[] | undefined;
}

export class Git {
  private drivers: Promise<string[]> | undefined;

  constructor(
    readonly path: string,
    private readonly env: NodeJS.ProcessEnv,
    private readonly signal?: AbortSignal,
  ) {}

  async run(args: readonly string[], options: RunInput = {}) {
    const overrides = args[0] === 'config' ? [] : await this.driverOverrides();
    const result = await runAsync('git', [...settingArgs([...SETTINGS, ...overrides]), ...args], {
      cwd: this.path,
      env: gitEnv(this.env, options.index),
      input: options.input,
      signal: this.signal,
    });
    if (result.status === 0 || options.accept?.includes(result.status!)) return result;
    const said = linesOf(result.stderr.toString('utf8'));
    const reason = said.length ? said : [result.error?.message ?? `exit ${result.status}`];
    throw new ApplyRefusal([`git ${args[0]} failed in ${this.path}`, ...reason]);
  }

  async text(args: readonly string[], options?: RunInput): Promise<string> {
    return (await this.run(args, options)).stdout.toString('utf8').trim();
  }

  // A custom merge driver could drop one side: it is replaced by git's own text merge.
  private driverOverrides(): Promise<string[]> {
    this.drivers ??= this.run(
      ['config', '-z', '--name-only', '--get-regexp', '^merge\\..*\\.driver$'],
      {
        accept: [1],
      },
    ).then((result) => fields(result.stdout).map((name) => `${name}=git merge-file -q %A %O %B`));
    return this.drivers;
  }

  async requireVersion(): Promise<void> {
    const said = await this.text(['--version']);
    const [, major, minor] = /(\d+)\.(\d+)/.exec(said) ?? [];
    const found = [Number(major), Number(minor)] as const;
    if (found[0] > MINIMUM[0] || (found[0] === MINIMUM[0] && found[1] >= MINIMUM[1])) return;
    throw new ApplyRefusal([`Applying needs git ${MINIMUM.join('.')} or later; found: ${said}`]);
  }

  commonDirectory(): Promise<string> {
    return this.text(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  }

  async unfinished(): Promise<void> {
    for (const name of UNFINISHED) {
      const path = await this.text(['rev-parse', '--path-format=absolute', '--git-path', name]);
      if (!exists(path)) continue;
      throw new ApplyRefusal([`${this.path} has a git operation to finish or abort (${name})`]);
    }
  }

  async unmerged(): Promise<void> {
    const found = fields((await this.run(['ls-files', '-u', '-z'])).stdout);
    if (!found.length) return;
    const files = [...new Set(found.map((line) => line.slice(line.indexOf('\t') + 1)))];
    throw new ApplyRefusal(
      [`${this.path} has unmerged files: resolve them first`, ...files],
      files,
    );
  }

  // `use` gets a private copy of the index, which the user's own stays apart from.
  private async withIndex<T>(use: (index: string, folder: string) => Promise<T>): Promise<T> {
    const folder = temporaryFolder('rucher-index-');
    try {
      const index = join(folder, 'index');
      const real = await this.text(['rev-parse', '--path-format=absolute', '--git-path', 'index']);
      if (exists(real)) copyKeepingTime(real, index);
      return await use(index, folder);
    } finally {
      rm(folder, { recursive: true, force: true });
    }
  }

  /**
   * A commit of everything as it is now: HEAD, staged, unstaged and untracked. `include` names files
   * to take even when ignored.
   */
  snapshot(include: readonly string[] = []): Promise<string> {
    return this.withIndex(async (index) => {
      await this.unmerged();
      const tagged = fields((await this.run(['ls-files', '-v', '-z'], { index })).stdout);
      // Files marked assume-unchanged or skip-worktree would be read as the index has them.
      const marked = tagged.filter((line) => !line.startsWith('H ')).map((line) => line.slice(2));
      if (marked.length) {
        const input = marked.map((path) => `${path}\0`).join('');
        for (const flag of ['--no-assume-unchanged', '--no-skip-worktree']) {
          await this.run(['update-index', flag, '-z', '--stdin'], { index, input });
        }
      }
      await this.run(['add', '-A', '.'], { index });
      const present = include.filter((path) => this.isFile(path));
      for (let start = 0; start < present.length; start += 200) {
        const batch = present.slice(start, start + 200);
        await this.run(['--literal-pathspecs', 'add', '-f', '--', ...batch], { index });
      }
      return this.commit(await this.text(['write-tree'], { index }), 'HEAD');
    });
  }

  commit(tree: string, parent: string): Promise<string> {
    return this.text(['commit-tree', tree, '-p', parent, '-m', 'rucher snapshot']);
  }

  /** The tree of `commit` with these files set to the given entries. */
  treeWith(commit: string, entries: readonly { path: string; entry: Entry | undefined }[]) {
    return this.withIndex(async (index) => {
      await this.run(['read-tree', commit], { index });
      const input = indexInfo(entries, commit);
      await this.run(['update-index', '-z', '--index-info'], { index, input });
      return this.text(['write-tree'], { index });
    });
  }

  /** The tree of what is staged. */
  indexTree(): Promise<string> {
    return this.withIndex((index) => this.text(['write-tree'], { index }));
  }

  /** Sets these files in the user's own index. */
  async stage(entries: readonly { path: string; entry: Entry | undefined }[]): Promise<void> {
    if (!entries.length) return;
    const zero = await this.text(['rev-parse', 'HEAD']);
    await this.run(['update-index', '-z', '--index-info'], { input: indexInfo(entries, zero) });
  }

  async indexLocked(): Promise<void> {
    const path = await this.text([
      'rev-parse',
      '--path-format=absolute',
      '--git-path',
      'index.lock',
    ]);
    if (!exists(path)) return;
    throw new ApplyRefusal([`${this.path} is being used by another git command (${path})`]);
  }

  /**
   * Commits `commit`'s tree on HEAD as the user would: their identity, hooks and settings, with
   * the reflog entry starting with `action`. Their index is not touched. Throws what git and the
   * hooks said. It is never killed: hooks may hold the user's unstaged edits aside meanwhile.
   */
  commitAsUser(
    commit: string,
    message: string,
    action: string,
    started: (processId: number) => void,
  ): Promise<void> {
    return this.withIndex(async (index, folder) => {
      await this.run(['read-tree', '--reset', commit], { index });
      const result = await runAsync(
        'git',
        ['-c', 'core.logAllRefUpdates=true', 'commit', '-q', '-F', '-'],
        {
          cwd: this.path,
          env: {
            ...withoutRedirects(this.env),
            GIT_INDEX_FILE: index,
            GIT_REFLOG_ACTION: action,
            GIT_TERMINAL_PROMPT: '0',
          },
          input: message,
          detached: true,
          started,
          output: join(folder, 'said'),
          keep: 16_000,
        },
      );
      if (result.status === 0) return;
      const said = linesOf(result.stdout.toString('utf8')).slice(-SAID_LINES);
      const how = result.error?.message ?? `git commit failed with ${result.status ?? 'a signal'}`;
      throw new ApplyRefusal([`${this.path} refused the commit: ${how}`, ...said]);
    });
  }

  /** The branch HEAD is on, as a full ref name; `HEAD` itself when detached. */
  async headRef(): Promise<string> {
    const said = await this.text(['symbolic-ref', '-q', 'HEAD'], { accept: [1] });
    return said || 'HEAD';
  }

  /** Whether `commit` is `of` or one of its ancestors. */
  async isAncestor(commit: string, of: string): Promise<boolean> {
    const result = await this.run(['merge-base', '--is-ancestor', commit, of], { accept: [1] });
    return result.status === 0;
  }

  async onRemote(commit: string): Promise<boolean> {
    const found = await this.text(['for-each-ref', '--contains', commit, 'refs/remotes']);
    return found !== '';
  }

  async stashes(): Promise<string[]> {
    return linesOf(await this.text(['stash', 'list', '--format=%H %gs']));
  }

  /** The reflog entries of a ref, newest first. */
  async reflog(ref: string): Promise<{ commit: string; subject: string }[]> {
    const said = await this.text(['log', '-g', '-n', '1000', '--format=%H%x09%gs', ref, '--']);
    return linesOf(said).map((line) => {
      const tab = line.indexOf('\t');
      return { commit: line.slice(0, tab), subject: line.slice(tab + 1) };
    });
  }

  async changes(before: string, after: string): Promise<Change[]> {
    const found = fields(
      (await this.run(['diff-tree', '-r', '-z', '--no-renames', '--full-index', before, after]))
        .stdout,
    );
    const changes: Change[] = [];
    for (let at = 0; at < found.length; at += 2) {
      const [fromMode, toMode, fromOid, toOid] = found[at]!.slice(1).split(' ') as string[];
      const entry = (mode: string, oid: string) => (/^0+$/.test(mode) ? undefined : { mode, oid });
      changes.push({
        path: found[at + 1]!,
        from: entry(fromMode!, fromOid!),
        to: entry(toMode!, toOid!),
      });
    }
    return changes;
  }

  /** What `commit` holds at each of these paths. */
  async entries(commit: string, paths: readonly string[]): Promise<Map<string, Entry>> {
    const wanted = new Set(paths);
    const found = fields((await this.run(['ls-tree', '-r', '-z', '--full-tree', commit])).stdout);
    const entries = new Map<string, Entry>();
    for (const line of found) {
      const tab = line.indexOf('\t');
      const path = line.slice(tab + 1);
      if (!wanted.has(path)) continue;
      const [mode, , oid] = line.slice(0, tab).split(' ') as string[];
      entries.set(path, { mode: mode!, oid: oid! });
    }
    return entries;
  }

  async write(before: string, after: string): Promise<void> {
    const patch = (
      await this.run([
        'diff-tree',
        '-r',
        '-p',
        '--binary',
        '--full-index',
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        '-U3',
        '--src-prefix=a/',
        '--dst-prefix=b/',
        before,
        after,
      ])
    ).stdout;
    // git apply fails on an empty patch.
    if (!patch.length) return;
    // A failure of the real run may leave files half written, one of the check cannot.
    try {
      await this.run(['apply', '--check', '--whitespace=nowarn'], { input: patch });
    } catch (error) {
      throw new ApplyUntouched((error as ApplyRefusal).lines);
    }
    await this.run(['apply', '--whitespace=nowarn'], { input: patch });
  }

  async merge(base: string, ours: string, theirs: string) {
    const result = await this.run(
      ['merge-tree', '--write-tree', '-z', '--name-only', `--merge-base=${base}`, ours, theirs],
      { accept: [1] },
    );
    const [tree, ...rest] = fields(result.stdout);
    if (result.status === 0) return { tree: tree!, conflict: undefined };
    const end = rest.indexOf('');
    const files = [...new Set(rest.slice(0, end))];
    const lines: string[] = [];
    // Each message is: a path count, the paths, a type, then its text.
    for (let at = end + 1; at < rest.length;) {
      const paths = Number(rest[at]);
      const type = rest[at + paths + 1]!;
      if (type.startsWith('CONFLICT')) lines.push(rest[at + paths + 2]!.trim());
      at += paths + 3;
    }
    return { tree: tree!, conflict: { files, lines } };
  }

  // A file, or a link: what a write would replace.
  isFile(path: string): boolean {
    try {
      return !lstat(join(this.path, path)).isDirectory();
    } catch {
      return false;
    }
  }

  /** Whether the file on disk is the start of what `commit` has there: a write of it cut short. */
  async isPartial(path: string, commit: string): Promise<boolean> {
    let written: Buffer;
    try {
      const full = join(this.path, path);
      if (!lstat(full).isFile()) return false;
      written = readBytes(full);
    } catch {
      return false;
    }
    const expected = await this.run(['cat-file', '--filters', `${commit}:${path}`], {
      accept: [128],
    });
    if (expected.status !== 0) return false;
    return expected.stdout.subarray(0, written.length).equals(written);
  }
}
