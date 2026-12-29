import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { globalConfigPath } from '@rucher/config';
import { rucherPaths, worktreesDirectory } from '@rucher/system';
import {
  ApplyEngine,
  createAgentWorktree,
  createWorkspace,
  openCarnetStore,
  type ApplyEngineOptions,
} from '../src/index.ts';
import { seedDatabase } from './migrated-database.ts';

export const SESSION = '5b1f9d0e-6c3a-4a57-9a1f-2f7d9b3c1e40';

export const numbered = (label = 'line') =>
  Array.from({ length: 40 }, (_, at) => `${label} ${at + 1}`).join('\n') + '\n';

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export const put = (folder: string, path: string, text: string | Buffer) => {
  mkdirSync(join(folder, path, '..'), { recursive: true });
  writeFileSync(join(folder, path), text);
};

export const read = (folder: string, path: string) => readFileSync(join(folder, path), 'utf8');

/** Replaces one numbered line's end. */
export const mark = (folder: string, path: string, line: number, word: string) => {
  const lines = read(folder, path).split('\n');
  lines[line - 1] += ` ${word}`;
  writeFileSync(join(folder, path), lines.join('\n'));
};

/** Every file of the work tree, with its mode and content, ignored ones included. */
export function files(folder: string): Record<string, string> {
  const found: Record<string, string> = {};
  const visit = (relative: string) => {
    for (const name of readdirSync(join(folder, relative)).sort()) {
      if (name === '.git') continue;
      const path = relative ? `${relative}/${name}` : name;
      const stat = lstatSync(join(folder, path));
      if (stat.isDirectory()) visit(path);
      else if (stat.isSymbolicLink()) found[path] = `-> ${readlinkSync(join(folder, path))}`;
      else {
        const executable = stat.mode & 0o111 ? 'x ' : '';
        found[path] = executable + readFileSync(join(folder, path)).toString('latin1');
      }
    }
  };
  visit('');
  return found;
}

export const indexBytes = (repo: string) => readFileSync(join(repo, '.git/index'));
export const staged = (repo: string) => git(repo, 'diff', '--cached', '--binary');
export const status = (repo: string) =>
  git(repo, '-c', 'status.renames=false', 'status', '--porcelain', '--untracked-files=all');
export const applyRefs = (repo: string) =>
  git(repo, 'for-each-ref', '--format=%(refname)', 'refs/rucher/apply').split('\n').filter(Boolean);

export function makeRepo(path: string): void {
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q', '-b', 'main');
  // What the user's own commits are made with.
  git(path, 'config', 'user.name', 'shop');
  git(path, 'config', 'user.email', 'shop@localhost');
  put(path, 'mod.txt', numbered());
  put(path, 'other.txt', numbered());
  put(path, 'del.txt', numbered());
  put(path, 'old.txt', numbered('name'));
  put(path, 'user.txt', numbered());
  put(path, 'run.sh', 'echo hi\n');
  put(path, 'bin.dat', Buffer.concat([Buffer.alloc(3000, 'x'), Buffer.from([0, 1, 2])]));
  put(path, '.gitignore', 'ignored/\n*.log\n');
  git(path, 'add', '-A');
  git(path, 'commit', '-q', '-m', 'base');
}

export interface Fixture {
  root: string;
  env: NodeJS.ProcessEnv;
  // The main checkouts, in the workspace.
  repos: string[];
  repo: string;
  engine: ApplyEngine;
  store: ReturnType<typeof openCarnetStore>;
  /**
   * An agent with a worktree of `repo` cut from `base`, HEAD by default; `released` puts it where
   * Rucher removes worktrees.
   */
  agent(
    name: string,
    options?: { repo?: string; base?: string; also?: string[]; released?: boolean; job?: number },
  ): string;
  /** An agent whose worktree the server made from what the checkout holds. */
  integrated(name: string, options?: { repo?: string; job?: number }): string;
  /** Hands the agent in and applies it. */
  apply(name: string): ReturnType<ApplyEngine['run']>;
  handIn(name: string): void;
  queue(...names: string[]): ReturnType<ApplyEngine['enqueue']>;
  check(command: string): void;
  /** Leaves a blocked apply to the user. */
  byHand(): void;
  /** A `git` that runs `script` before the real one, for the engine only. */
  wrapGit(script: string): void;
  newEngine(options?: Partial<ApplyEngineOptions>): ApplyEngine;
  dispose(): void;
}

export function makeFixture(
  repoNames: readonly string[] = ['api'],
  at?: string,
  // A session whose agents the server runs.
  served = false,
): Fixture {
  const root = at ?? realpathSync(mkdtempSync(join(tmpdir(), 'rucher-apply-')));
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: root,
    RUCHER_HOME: join(root, 'home'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    // Kept for child processes: Carnet then only opens a file of the test run.
    VITEST: process.env.VITEST,
    CARNET_TEST_ROOT: process.env.CARNET_TEST_ROOT,
    // Spares the child processes compiling Rucher again each time.
    NODE_COMPILE_CACHE: join(tmpdir(), 'node-compile-cache'),
  };
  const repos = repoNames.map((name) => join(root, name));
  const fresh = !existsSync(repos[0]!);
  if (fresh) {
    for (const repo of repos) makeRepo(repo);
    seedDatabase(env);
    createWorkspace('shop', { repos, env });
  }
  const store = openCarnetStore({ env });
  const carnet = store.workspace('shop');
  if (fresh) {
    if (served) {
      carnet.sessions.create({
        id: SESSION,
        kind: 'active',
        name: 'cart',
        cwd: root,
        interface: 'rucher',
      });
    } else {
      carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
    }
  }
  const start = (name: string, path: string, providerData: Record<string, unknown>, job?: number) =>
    carnet.agents.start(SESSION, {
      ...(job === undefined ? {} : { job }),
      name,
      kind: 'implement',
      task: `${name} task`,
      isolatedSpace: path,
      providerData,
    });
  const newEngine = (options: Partial<ApplyEngineOptions> = {}) =>
    new ApplyEngine(store, { env, ...options });

  const configure = (patch: Record<string, unknown>) => {
    const path = globalConfigPath(rucherPaths(env).config);
    mkdirSync(join(path, '..'), { recursive: true });
    const kept = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as object) : {};
    writeFileSync(path, JSON.stringify({ ...kept, ...patch }));
  };

  const fixture: Fixture = {
    root,
    env,
    repos,
    repo: repos[0]!,
    store,
    engine: newEngine(),
    newEngine,
    agent(name, { repo = repos[0]!, base, also = [], released = false, job } = {}) {
      const worktrees = released ? worktreesDirectory(carnet.workspace!) : join(root, 'worktrees');
      const cut = (of: string, folder: string, from: string) => {
        git(of, 'worktree', 'add', '-q', '-b', `rucher/s/${folder}`, join(worktrees, folder), from);
        return join(worktrees, folder);
      };
      const from = base ?? git(repo, 'rev-parse', 'HEAD').trim();
      const path = cut(repo, name, from);
      const spaces = also.map((other, at) => ({
        path: cut(other, `${name}-${at}`, 'HEAD'),
        baseCommit: git(other, 'rev-parse', 'HEAD').trim(),
      }));
      start(name, path, { baseCommit: from, ...(spaces.length ? { spaces } : {}) }, job);
      return path;
    },
    integrated(name, { repo, job } = {}) {
      const made = createAgentWorktree(carnet, SESSION, {
        name,
        kind: 'implement',
        integrated: true,
        ...(repo ? { repo } : {}),
      });
      start(name, made.path, { baseCommit: made.base, branch: made.branch }, job);
      return made.path;
    },
    handIn(name) {
      const reportPath = join(root, 'reports', `${name}.md`);
      put(root, `reports/${name}.md`, `## Done\n\n- x\n\n## Commit message\n\n${name} work\n`);
      carnet.agents.update(SESSION, name, { status: 'apply', reportPath });
    },
    queue(...names) {
      for (const name of names) fixture.handIn(name);
      return fixture.engine.enqueue(SESSION, names);
    },
    async apply(name) {
      const [entry] = await fixture.queue(name);
      return fixture.engine.run(entry!.id);
    },
    check(command) {
      configure({ apply: { check: command } });
    },
    byHand() {
      configure({ autonomy: { gestures: { triage: 'human' } } });
    },
    wrapGit(script) {
      const bin = join(root, 'bin');
      mkdirSync(bin, { recursive: true });
      const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      writeFileSync(join(bin, 'git'), `#!/bin/sh\nREAL='${real}'\n${script}\nexec "$REAL" "$@"\n`);
      chmodSync(join(bin, 'git'), 0o755);
      env.PATH = `${bin}:${process.env.PATH}`;
    },
    dispose() {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
  return fixture;
}
