import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  applyRefs,
  files,
  type Fixture,
  git,
  indexBytes,
  makeFixture,
  mark,
  put,
  status,
} from '../../core/tests/apply-fixture.ts';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 30_000 });

const fixtures: Fixture[] = [];
afterEach(() => {
  for (const made of fixtures.splice(0)) made.dispose();
});

// What `rucher server run` does at start, on the fixture's home.
async function serverStart(f: Fixture): Promise<void> {
  const server = await startServer({
    env: f.env,
    version: '0.0.0-test',
    harness: () => fakeHarness(),
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(f.root, 'run', 'server.sock'),
    idleMinutes: 0,
    log: { path: join(f.root, 'server.log'), write: () => undefined },
  });
  await server.stop();
}

const child = fileURLToPath(new URL('./apply-crash-child.ts', import.meta.url));

function runKilled(f: Fixture, script: string, ...args: string[]): void {
  f.wrapGit(script);
  const run = spawnSync(
    process.execPath,
    ['--experimental-transform-types', '--conditions=development', child, ...args],
    { env: f.env, encoding: 'utf8' },
  );
  f.env.PATH = process.env.PATH;
  expect(run.signal).toBe('SIGKILL');
}

/** Applies in another process, which the wrapped git kills. */
async function killedApply(script: string, check?: string) {
  const f = makeFixture();
  fixtures.push(f);
  const w = f.agent('one');
  mark(w, 'mod.txt', 3, 'A');
  mark(w, 'other.txt', 3, 'A');
  put(w, 'new', 'n\n');
  mark(f.repo, 'mod.txt', 30, 'USER');
  if (check) f.check(check);
  const before = { files: files(f.repo), index: indexBytes(f.repo), status: status(f.repo) };
  const [entry] = await f.queue('one');
  runKilled(f, script, String(entry!.id));
  const carnet = f.store.workspace('shop');
  expect(carnet.applies.locks()).toMatchObject([{ repo: f.repo, applyId: entry!.id }]);
  expect(carnet.applies.get(entry!.id)!.state).toBe('applying');
  return { f, before, carnet, id: entry!.id };
}

const PART = `case " $* " in *" apply --whitespace"*) "$REAL" "$@" --include=mod.txt --include=new; kill -9 $PPID; exit 1;; esac`;

test('a write cut by a crash is taken back at the next start, before the lock goes', async () => {
  const { f, before, carnet, id } = await killedApply(PART);
  expect(files(f.repo)).not.toEqual(before.files);

  await serverStart(f);

  expect(files(f.repo)).toEqual(before.files);
  expect(indexBytes(f.repo).equals(before.index)).toBe(true);
  expect(status(f.repo)).toBe(before.status);
  expect(carnet.applies.locks()).toEqual([]);
  expect(carnet.applies.get(id)).toMatchObject({
    state: 'blocked',
    blocked: [{ cause: 'target' }],
  });
});

test('a file half written is put back, one changed since is left and holds the repo', async () => {
  const { f, carnet, id } = await killedApply(PART);
  // Cut short, as a crash leaves it.
  put(f.repo, 'mod.txt', readFileSync(join(f.repo, 'mod.txt')).subarray(0, 40));
  put(f.repo, 'other.txt', 'mine now\n');

  await serverStart(f);

  expect(readFileSync(join(f.repo, 'mod.txt'), 'utf8')).toContain('line 30 USER');
  expect(readFileSync(join(f.repo, 'other.txt'), 'utf8')).toBe('mine now\n');
  expect(existsSync(join(f.repo, 'new'))).toBe(false);
  expect(carnet.applies.get(id)).toMatchObject({
    state: 'blocked',
    blocked: [{ cause: 'check', files: ['other.txt'] }],
  });
  // The commits to recover from stay.
  expect(applyRefs(f.repo)).toHaveLength(3);
});

test('a crash during apply.check leaves the changes in place, blocked', async () => {
  const { f, carnet, id } = await killedApply('', 'kill -9 $PPID');
  const written = files(f.repo);

  await serverStart(f);

  expect(files(f.repo)).toEqual(written);
  expect(carnet.applies.locks()).toEqual([]);
  expect(carnet.applies.get(id)).toMatchObject({ state: 'blocked', blocked: [{ cause: 'check' }] });
});

test('a crash during apply.check leaves the changes revertible', async () => {
  const { f, id } = await killedApply('', 'kill -9 $PPID');
  await serverStart(f);
  const engine = f.newEngine();

  expect(await engine.revert(id)).toEqual({ done: true });
});

test('what a crash recovery leaves can be reverted', async () => {
  const { f, id } = await killedApply(PART);
  mark(f.repo, 'mod.txt', 20, 'SINCE');
  await serverStart(f);

  expect(await f.newEngine().revert(id)).toEqual({ done: true });

  const text = readFileSync(join(f.repo, 'mod.txt'), 'utf8');
  expect(text).not.toContain('line 3 A');
  expect(text).toContain('line 20 SINCE');
  expect(text).toContain('line 30 USER');
});

test('a second crash, during the restore, loses nothing', async () => {
  const { f, before, carnet, id } = await killedApply(PART);
  // The restore is cut while rewriting the file with what it held before.
  put(f.root, 'start', before.files['mod.txt']!.slice(0, 120));
  runKilled(
    f,
    `case " $* " in *" apply --whitespace"*) cp '${join(f.root, 'start')}' '${join(f.repo, 'mod.txt')}'; kill -9 $PPID; exit 1;; esac`,
    'recover',
  );

  await serverStart(f);

  expect(files(f.repo)).toEqual(before.files);
  expect(carnet.applies.get(id)).toMatchObject({
    state: 'blocked',
    blocked: [{ cause: 'target' }],
  });
});

test('a restore that fails holds the repo, and says why', async () => {
  const { f, carnet, id } = await killedApply(PART);
  const blob = git(f.repo, 'rev-parse', 'HEAD:user.txt').trim();
  const stages = [1, 2, 3].map((stage) => `100644 ${blob} ${stage}\tuser.txt\n`).join('');
  execFileSync('git', ['update-index', '--index-info'], {
    cwd: f.repo,
    input: `0 ${'0'.repeat(40)}\tuser.txt\n${stages}`,
  });

  await serverStart(f);

  expect(carnet.applies.locks()).toEqual([]);
  const entry = carnet.applies.get(id)!;
  expect(entry).toMatchObject({ state: 'blocked', blocked: [{ cause: 'check' }] });
  expect(entry.blocked![0]!.lines.join('\n')).toContain('unmerged');
  expect(applyRefs(f.repo)).toHaveLength(3);
});

test('one repo that cannot be restored does not stop the other', async () => {
  const f = makeFixture(['api', 'web']);
  fixtures.push(f);
  const [api, web] = f.repos as [string, string];
  const w = f.agent('one', { also: [web] });
  mark(w, 'mod.txt', 3, 'API');
  mark(join(w, '..', 'one-0'), 'mod.txt', 3, 'WEB');
  const [entry] = await f.queue('one');
  // Both repos are written, then the process dies.
  runKilled(
    f,
    `case " $* " in *" apply --whitespace"*) "$REAL" "$@"; [ "$PWD" != '${web}' ] || kill -9 $PPID; exit 0;; esac`,
    String(entry!.id),
  );
  put(api, '.git/index', 'broken');

  await serverStart(f);

  expect(readFileSync(join(web, 'mod.txt'), 'utf8')).not.toContain('WEB');
  expect(f.store.workspace('shop').applies.get(entry!.id)).toMatchObject({
    state: 'blocked',
    blocked: [{ repo: api, cause: 'check' }],
  });
});

test('a crash just after a revert leaves it done', async () => {
  const f = makeFixture();
  fixtures.push(f);
  mark(f.agent('one'), 'mod.txt', 3, 'A');
  const entry = (await f.apply('one'))!;
  // The first ref dropped comes after the revert is recorded.
  runKilled(
    f,
    `case " $* " in *" update-ref -d "*) kill -9 $PPID; exit 1;; esac`,
    String(entry.id),
    'revert',
  );

  await serverStart(f);

  expect(readFileSync(join(f.repo, 'mod.txt'), 'utf8')).not.toContain('line 3 A');
  expect(f.store.workspace('shop').applies.locks()).toEqual([]);
});

test('a file emptied since the crash is put back, and named', async () => {
  const { f, carnet, id } = await killedApply(PART);
  put(f.repo, 'mod.txt', '');

  await serverStart(f);

  const [blocked] = carnet.applies.get(id)!.blocked!;
  expect(blocked!.lines.slice(1)).toEqual([
    `Put back in ${f.repo}, as they were missing or cut short:`,
    'mod.txt',
  ]);
});
