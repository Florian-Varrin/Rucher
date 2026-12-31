import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createVitest } from 'vite-plus/test/node';
import {
  addCoverage,
  merge,
  packageOf,
  select,
  withoutSession,
  type Dependencies,
  type Entry,
  type Links,
} from './links.ts';
import { outsideLines } from './outside.ts';

const USAGE = `pnpm run test                          every test, refreshing the record (not in CI)
pnpm run test:linked [commit]          tests linked to the changes since the commit (default HEAD)
pnpm run test:linked --list [commit]   print them without running
pnpm run test:linked --record [pkg…]   tests of these packages (default all), recorded`;

const root = resolve(import.meta.dirname, '../..');
const RECORD = '.linked-tests.json';

const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
const gitFiles = (command: string, ...args: string[]): string[] =>
  git(command, '-z', ...args)
    .split('\0')
    .filter(Boolean);

const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;

const packages = readdirSync(join(root, 'packages')).filter((name) =>
  existsSync(join(root, 'packages', name, 'package.json')),
);

function dependencies(): Dependencies {
  return Object.fromEntries(
    packages.map((name) => {
      const manifest = readJson<Record<string, Record<string, string> | undefined>>(
        join(root, 'packages', name, 'package.json'),
      );
      const all = { ...manifest.dependencies, ...manifest.devDependencies };
      const own = Object.keys(all).filter((key) => key.startsWith('@rucher/'));
      return [name, own.map((key) => key.slice('@rucher/'.length))];
    }),
  );
}

// A worktree has no record of its own until it records: the main checkout's serves, and seeds it.
function savedLinks(): Links | undefined {
  const main = dirname(resolve(root, git('rev-parse', '--git-common-dir').trim()));
  const file = [root, main].map((folder) => join(folder, RECORD)).find(existsSync);
  return file ? readJson<Links>(file) : undefined;
}

const testFiles = (...patterns: string[]): string[] =>
  gitFiles('ls-files', '--cached', '--others', '--exclude-standard', '--', ...patterns).filter(
    (file) => existsSync(join(root, file)),
  );

function vitest(folder: string, args: string[]): boolean {
  console.log(`\n> ${folder || 'scripts'}`);
  const result = spawnSync('vp', ['test', ...args], {
    cwd: join(root, folder),
    stdio: 'inherit',
    env: withoutSession(process.env),
  });
  if (result.error) throw result.error;
  return result.status === 0;
}

// Vitest's own import graph, as `--changed` reads it, but for these files only.
async function importing(name: string, files: string[]): Promise<string[]> {
  const vitest = await createVitest('test', {
    root: join(root, 'packages', name),
    related: files.map((file) => join(root, file)),
    watch: false,
  });
  try {
    const found = await vitest.getRelevantTestSpecifications();
    return found.map(({ moduleId }) => relative(root, moduleId));
  } finally {
    await vitest.close();
  }
}

// The changed lines of a file on both sides of the diff; all of them for an untracked one.
function changedLines(file: string, since: string, untracked: boolean) {
  const before: number[] = [];
  const after: number[] = [];
  if (untracked) {
    const lines = readFileSync(join(root, file), 'utf8').split('\n');
    return { before, after: lines.map((_, index) => index + 1) };
  }
  const options = ['-U0', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color'];
  const diff = git('diff', ...options, since, '--', file);
  for (const [, a, b = '1', c, d = '1'] of diff.matchAll(
    /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm,
  )) {
    for (let line = 0; line < Number(b); line += 1) before.push(Number(a) + line);
    for (let line = 0; line < Number(d); line += 1) after.push(Number(c) + line);
  }
  return { before, after };
}

function warnOutsideFunctions(files: string[], since: string, untracked: Set<string>): void {
  const found = files.flatMap((file) => {
    const { before, after } = changedLines(file, since, untracked.has(file));
    const path = join(root, file);
    const now = existsSync(path) ? outsideLines(file, readFileSync(path, 'utf8'), after) : [];
    const then = before.length ? outsideLines(file, git('show', `${since}:${file}`), before) : [];
    if (!now || !then) return [`${file} (cannot tell)`];
    const where = [
      ...(now.length ? [`lines ${now.join(', ')}`] : []),
      ...(then.length ? [`removed or replaced lines ${then.join(', ')}`] : []),
    ];
    return where.length ? [`${file} (${where.join('; ')})`] : [];
  });
  if (!found.length) return;
  console.log(
    `Changed outside functions: a test that only reads what changed there (a constant, a table), without running a function of the file, is NOT selected:\n  ${found.join('\n  ')}`,
  );
}

async function runLinked(since: string | undefined, listOnly: boolean): Promise<boolean> {
  const untracked = new Set(gitFiles('ls-files', '--others', '--exclude-standard'));
  const tracked = gitFiles('diff', '--name-only', '--no-renames', since ?? 'HEAD', '--');
  const changed = [...new Set([...tracked, ...untracked])];
  const saved = savedLinks();
  if (!saved) console.log(`No record yet (${RECORD}): run \`pnpm run test\`.`);
  const links = saved ?? {};
  const selection = select(changed, links, dependencies(), (file) => existsSync(join(root, file)));
  const tests = new Set(selection.tests);
  warnOutsideFunctions(selection.ran, since ?? 'HEAD', untracked);
  if (selection.unknown.length) {
    console.log(`Not in the record, searched by imports:\n  ${selection.unknown.join('\n  ')}`);
    for (const name of selection.fallback) {
      for (const file of await importing(name, selection.unknown)) tests.add(file);
    }
  }
  const unrecorded = new Set(testFiles('packages/*.test.ts').filter((file) => !(file in links)));
  if (unrecorded.size && changed.length) {
    console.log(
      `${unrecorded.size} test files are not in the record: only imports link them to the changes.`,
    );
    for (const name of new Set([...unrecorded].map((file) => packageOf(file)!))) {
      for (const file of await importing(name, changed)) {
        if (unrecorded.has(file)) tests.add(file);
      }
    }
  }
  const scripts = changed.some((file) => file.startsWith('scripts/'))
    ? testFiles('scripts/*.test.ts')
    : [];
  if (!tests.size && !scripts.length) console.log('No linked test.');
  if (listOnly) {
    for (const file of [...tests, ...scripts].sort()) console.log(file);
    return true;
  }
  let passed = true;
  for (const name of packages) {
    const files = [...tests].filter((file) => packageOf(file) === name);
    if (!files.length) continue;
    const paths = files.map((file) => join(root, file));
    passed = vitest(`packages/${name}`, ['run', ...paths]) && passed;
  }
  if (scripts.length) passed = vitest('', ['run', '--dir', 'scripts']) && passed;
  return passed;
}

// False once no process of the group is left.
function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

async function groupGone(pid: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (signalGroup(pid, 0) && Date.now() < deadline) await setTimeout(100);
  signalGroup(pid, 'SIGKILL');
}

// Through `vp run`, which keeps the packages' order and concurrency.
async function testPackages(names: string[], recording: boolean): Promise<boolean> {
  const unknown = names.filter((name) => !packages.includes(name));
  if (unknown.length) throw new Error(`No such package: ${unknown.join(', ')}`);
  const out = recording ? mkdtempSync(join(tmpdir(), 'linked-tests-')) : undefined;
  const filters = (names.length ? names : ['*']).flatMap((name) => ['--filter', `@rucher/${name}`]);
  const config = join(import.meta.dirname, 'record.config.ts');
  const args = [
    'run',
    // A replayed result records nothing, and a cached task does not get the environment.
    ...(out ? ['--no-cache'] : []),
    ...filters,
    'test',
    ...(out ? ['--config', config, '--root', '.'] : []),
  ];
  let child: ChildProcess | undefined;
  let stopped = false;
  // To the whole group: `vp` alone would leave its workers writing into a removed folder.
  const stop = (signal: NodeJS.Signals) => {
    stopped = true;
    if (child?.pid) signalGroup(child.pid, signal);
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  if (out) for (const signal of signals) process.on(signal, stop);
  try {
    const status = await new Promise<number | null>((done, failed) => {
      child = spawn('vp', args, {
        cwd: root,
        // Its own group to signal; a background group may not read the terminal.
        detached: !!out,
        stdio: [out ? 'ignore' : 'inherit', 'inherit', 'inherit'],
        env: out ? { ...withoutSession(process.env), LINKED_TESTS_OUT: out } : process.env,
      });
      child.on('error', failed);
      child.on('close', done);
    });
    if (stopped && child?.pid) await groupGone(child.pid);
    if (out && !stopped) save(out);
    return status === 0 && !stopped;
  } finally {
    if (out) rmSync(out, { recursive: true, force: true, maxRetries: 3 });
    for (const signal of signals) process.off(signal, stop);
  }
}

function save(out: string): void {
  const file = join(root, RECORD);
  const links = savedLinks() ?? {};
  for (const test of Object.keys(links)) {
    if (!existsSync(join(root, test))) delete links[test];
  }
  let count = 0;
  for (const folder of readdirSync(out)) {
    const own = join(out, folder, 'own.json');
    // A test file that did not load keeps what it last ran.
    if (!existsSync(own)) continue;
    type Own = Entry & { test: string; whole: boolean };
    const { test, whole, reads, ran } = readJson<Own>(own);
    const children = join(out, folder, 'children');
    for (const child of readdirSync(children)) {
      try {
        addCoverage(ran, readJson<{ result: [] }>(join(children, child)).result, root);
      } catch (error) {
        // A process killed while writing leaves a truncated file.
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    const name = relative(root, test);
    const entry = { ran, reads: reads.filter((path) => path !== RECORD).sort() };
    links[name] = whole ? entry : merge(links[name], entry);
    count += 1;
  }
  writeFileSync(`${file}.${process.pid}`, JSON.stringify(links));
  renameSync(`${file}.${process.pid}`, file);
  console.log(`\nRecorded ${count} test files in ${RECORD}.`);
}

const { values, positionals } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== '--'),
  options: {
    all: { type: 'boolean' },
    record: { type: 'boolean' },
    list: { type: 'boolean' },
    help: { type: 'boolean' },
  },
  allowPositionals: true,
});

if (values.help || (!values.record && positionals.length > 1)) console.log(USAGE);
else {
  let passed: boolean;
  if (values.all) passed = await testPackages([], !process.env.CI);
  else if (values.record) passed = await testPackages(positionals, true);
  else passed = await runLinked(positionals[0], !!values.list);
  process.exitCode = passed ? 0 : 1;
}
