import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  files,
  git,
  indexBytes,
  makeFixture,
  mark,
  SESSION,
  status,
} from '../../core/tests/apply-fixture.ts';
import {
  AFTER,
  at,
  disposeFixtures,
  fixtures,
  runKilled,
  second,
  serverStart,
  stacked,
} from './apply-recovery-fixture.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 30_000 });

afterEach(disposeFixtures);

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
