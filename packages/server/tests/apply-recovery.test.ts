import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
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
  SESSION,
  status,
} from '../../core/tests/apply-fixture.ts';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy } from './roomy.ts';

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
    decider: roomy,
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

/** Two entries applied on top of the user's own staged and unstaged work. */
async function stacked(repoNames?: string[]) {
  const f = makeFixture(repoNames);
  fixtures.push(f);
  const one = f.integrated('one');
  mark(one, 'mod.txt', 3, 'ONE');
  await f.apply('one');
  const two = f.integrated('two');
  put(two, 'new-two', '2\n');
  await f.apply('two');
  mark(f.repo, 'user.txt', 2, 'STAGED');
  git(f.repo, 'add', 'user.txt');
  mark(f.repo, 'user.txt', 30, 'UNSTAGED');
  const before = {
    head: git(f.repo, 'rev-parse', 'HEAD'),
    files: files(f.repo),
    index: indexBytes(f.repo),
    status: status(f.repo),
    staged: git(f.repo, 'diff', '--cached'),
  };
  return { f, before, worktrees: [one, two], carnet: f.store.workspace('shop') };
}

const at = (pattern: string, then: string) => `case " $* " in *"${pattern}"*) ${then};; esac`;
const KILL = 'kill -9 $PPID; exit 1';
const AFTER = `"$REAL" "$@"; ${KILL}`;
// The second time the command runs.
const second = (then: string) =>
  `if [ -e "$HOME/seen" ]; then ${then}; else touch "$HOME/seen"; fi`;

test.each([
  ['before the first commit', at(' commit -q -F ', KILL)],
  ['after the first commit', at(' commit -q -F ', AFTER)],
  ['after the last commit, not yet recorded', at(' commit -q -F ', second(AFTER))],
])('a commit killed %s is taken back', async (_, script) => {
  const { f, before, carnet } = await stacked();
  runKilled(f, script, 'commit', SESSION);
  expect(carnet.applies.locks()).toMatchObject([{ operation: 'commit' }]);

  await serverStart(f);

  expect(git(f.repo, 'rev-parse', 'HEAD')).toBe(before.head);
  expect(files(f.repo)).toEqual(before.files);
  expect(indexBytes(f.repo).equals(before.index)).toBe(true);
  expect(status(f.repo)).toBe(before.status);
  expect(carnet.applies.locks()).toEqual([]);
  expect(carnet.applies.repo(f.repo).stack.map((entry) => entry.agent)).toEqual(['one', 'two']);
});

test.each([
  [
    'before what is staged follows',
    at(' update-index -z --index-info ', `[ -n "$GIT_INDEX_FILE" ] || { ${KILL}; }`),
  ],
  [
    'once what is staged follows',
    at(' update-index -z --index-info ', `[ -n "$GIT_INDEX_FILE" ] || { ${AFTER}; }`),
  ],
  ['before a worktree goes', at(' worktree remove ', KILL)],
  ['between a worktree and its branch', at(' worktree remove ', AFTER)],
  ['between two agents', at(' worktree remove ', second(KILL))],
  ['before the refs are dropped', at(' update-ref -d ', KILL)],
  ['while the refs are dropped', at(' update-ref -d ', second(AFTER))],
])('a commit killed %s is finished', async (_, script) => {
  const { f, before, carnet, worktrees } = await stacked();
  runKilled(f, script, 'commit', SESSION);

  await serverStart(f);

  expect(git(f.repo, 'log', '--format=%s')).toBe('two work\none work\nbase\n');
  expect(files(f.repo)).toEqual(before.files);
  expect(git(f.repo, 'diff', '--cached')).toBe(before.staged);
  expect(status(f.repo)).toBe('MM user.txt\n');
  expect(carnet.applies.locks()).toEqual([]);
  expect(carnet.applies.repo(f.repo).stack).toEqual([]);
  expect(applyRefs(f.repo)).toEqual([]);
  expect(carnet.agents.list(SESSION, { includeClosed: false })).toEqual([]);
  expect(worktrees.filter((path) => existsSync(path))).toEqual([]);
  expect(git(f.repo, 'branch', '--format=%(refname:short)')).toBe('main\n');
});

test('a commit that outlives its server is waited for, then taken back', async () => {
  const { f, before, carnet } = await stacked();
  const hook = join(f.repo, '.git/hooks/pre-commit');
  // Kills the process that runs the engine, which is git's parent, then takes its time.
  writeFileSync(hook, '#!/bin/sh\nkill -9 $(ps -o ppid= -p $PPID)\nsleep 3\n');
  chmodSync(hook, 0o755);
  runKilled(f, '', 'commit', SESSION);
  const engine = f.newEngine();

  await engine.recover();

  expect(carnet.applies.locks()).toMatchObject([{ operation: 'commit' }]);
  expect(await engine.commit(SESSION)).toEqual({ done: false, busy: true });
  await vi.waitFor(() => expect(carnet.applies.locks()).toEqual([]), 20_000);
  await engine.stop();
  expect(git(f.repo, 'rev-parse', 'HEAD')).toBe(before.head);
  expect(git(f.repo, 'reflog', '-1', '--format=%gs')).toContain('commit undone');
  expect(indexBytes(f.repo).equals(before.index)).toBe(true);
  expect(status(f.repo)).toBe(before.status);
  expect(carnet.applies.repo(f.repo).stack.map((entry) => entry.agent)).toEqual(['one', 'two']);
});

// The hook sets the user's unstaged edits aside, and its server dies meanwhile.
async function killedWhileStashed(end: string) {
  const { f, before, carnet } = await stacked();
  mark(f.repo, 'mod.txt', 35, 'MINE');
  const mine = files(f.repo);
  const hook = join(f.repo, '.git/hooks/pre-commit');
  const kill = 'kill -9 $(ps -o ppid= -p $PPID)';
  writeFileSync(hook, `#!/bin/sh\ngit stash push -q --keep-index\n${kill}\nsleep 1\n${end}\n`);
  chmodSync(hook, 0o755);
  runKilled(f, '', 'commit', SESSION);
  const said: string[] = [];
  const engine = f.newEngine({ log: (line) => said.push(line) });
  await engine.recover();
  await vi.waitFor(() => expect(carnet.applies.locks()).toEqual([]), 20_000);
  await engine.stop();
  expect(git(f.repo, 'rev-parse', 'HEAD')).toBe(before.head);
  expect(git(f.repo, 'diff', '--cached')).toBe(before.staged);
  return { f, mine, said: said.join('\n') };
}

test('a hook that prints after its server died still gives the edits it set aside back', async () => {
  const { f, mine, said } = await killedWhileStashed('echo out; echo err >&2; git stash pop -q');

  expect(files(f.repo)).toEqual(mine);
  expect(git(f.repo, 'stash', 'list')).toBe('');
  expect(said).not.toContain('stash');
});

test('a stash a hook left after its server died is named', async () => {
  const { f, said } = await killedWhileStashed('exit 1');

  expect(said).toContain(git(f.repo, 'stash', 'list', '--format=%H').trim());
});

test.each([['renamed'], ['deleted']])(
  'a commit killed, then its branch %s, does not keep the repo locked',
  async (how) => {
    const { f, carnet } = await stacked();
    runKilled(f, at(' commit -q -F ', AFTER), 'commit', SESSION);
    if (how === 'deleted') {
      git(f.repo, 'update-ref', 'refs/heads/side', 'HEAD^');
      git(f.repo, 'symbolic-ref', 'HEAD', 'refs/heads/side');
      git(f.repo, 'branch', '-q', '-D', 'main');
    } else git(f.repo, 'branch', '-m', 'trunk');

    await serverStart(f);

    expect(carnet.applies.locks()).toEqual([]);
    expect(carnet.applies.repo(f.repo).stack.map((entry) => entry.agent)).toEqual(['one', 'two']);
    // The commit kept on the renamed branch is not left staged the other way round.
    if (how === 'renamed') {
      expect(git(f.repo, 'diff', '--cached', '--name-only')).toBe('user.txt\n');
      expect(await f.engine.commit(SESSION)).toMatchObject({ done: true });
      expect(git(f.repo, 'log', '--format=%s')).toBe('two work\none work\nbase\n');
    }
  },
);

test('a commit killed, then pushed by the user, is not taken back', async () => {
  const { f, carnet } = await stacked();
  git(f.root, 'init', '-q', '--bare', join(f.root, 'remote.git'));
  git(f.repo, 'remote', 'add', 'origin', join(f.root, 'remote.git'));
  runKilled(f, at(' commit -q -F ', AFTER), 'commit', SESSION);
  git(f.repo, 'push', '-q', 'origin', 'main');
  const pushed = git(f.repo, 'rev-parse', 'HEAD');

  await serverStart(f);

  expect(git(f.repo, 'rev-parse', 'HEAD')).toBe(pushed);
  expect(git(f.repo, 'diff', '--cached', '--name-only')).toBe('user.txt\n');
  expect(carnet.applies.locks()).toEqual([]);
});

test('a commit killed, then another branch checked out, is undone on its own branch', async () => {
  const { f, before, carnet } = await stacked();
  runKilled(f, at(' commit -q -F ', AFTER), 'commit', SESSION);
  git(f.repo, 'checkout', '-q', '-b', 'side');
  const side = git(f.repo, 'rev-parse', 'side');

  await serverStart(f);

  expect(git(f.repo, 'rev-parse', 'main')).toBe(before.head);
  expect(git(f.repo, 'rev-parse', 'side')).toBe(side);
  expect(carnet.applies.locks()).toEqual([]);
});

test('a commit of two repos killed in the second is taken back in both', async () => {
  const f = makeFixture(['api', 'web']);
  fixtures.push(f);
  const [api, web] = f.repos as [string, string];
  const one = f.agent('one', { also: [web] });
  mark(one, 'mod.txt', 3, 'API');
  mark(join(one, '../one-0'), 'mod.txt', 3, 'WEB');
  await f.apply('one');
  const before = f.repos.map((repo) => [git(repo, 'rev-parse', 'HEAD'), status(repo)]);

  runKilled(f, at(' commit -q -F ', second(AFTER)), 'commit', SESSION);
  await serverStart(f);

  expect([api, web].map((repo) => [git(repo, 'rev-parse', 'HEAD'), status(repo)])).toEqual(before);
  expect(f.store.workspace('shop').applies.locks()).toEqual([]);
});

test.each([
  ['in the middle of the write', PART.replace(' --include=new', ''), 'applied'],
  ['once written', at(' apply --whitespace', AFTER), 'applied'],
  ['once settled, before its refs are dropped', at(' update-ref -d ', KILL), 'unapplied'],
])('an unapply killed %s ends in a right state', async (_, script, state) => {
  const { f, before, carnet } = await stacked();
  runKilled(f, script, 'unapply', SESSION, 'one');

  await serverStart(f);

  expect(carnet.applies.locks()).toEqual([]);
  expect(indexBytes(f.repo).equals(before.index)).toBe(true);
  if (state === 'applied') {
    expect(files(f.repo)).toEqual(before.files);
    expect(carnet.applies.repo(f.repo).stack.map((entry) => entry.agent)).toEqual(['one', 'two']);
  } else {
    expect(readFileSync(join(f.repo, 'mod.txt'), 'utf8')).not.toContain('ONE');
    expect(carnet.applies.repo(f.repo).stack.map((entry) => entry.agent)).toEqual(['two']);
    expect(carnet.agents.get(SESSION, 'one')!.status).toBe('apply');
    // Only those of the entry still stacked.
    expect(applyRefs(f.repo)).toHaveLength(3);
  }
});
