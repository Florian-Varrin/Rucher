import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  applyRefs,
  files,
  git,
  indexBytes,
  makeFixture,
  mark,
  put,
  SESSION,
  status,
} from '../../core/tests/apply-fixture.ts';
import {
  AFTER,
  at,
  disposeFixtures,
  fixtures,
  KILL,
  killedApply,
  runKilled,
  serverStart,
  stacked,
  toDestination,
} from './apply-recovery-fixture.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 30_000 });

afterEach(disposeFixtures);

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

test.each([
  ['during the write', PART, 'run'],
  ['during the commit', at(' commit -q -F ', AFTER), 'commit'],
])(
  'a server stopped %s on a destination leaves the main folder alone',
  async (_, script, during) => {
    const { f, carnet, folder, entry, main, mainBefore } = await toDestination();
    const written = during === 'commit';
    if (written) await f.engine.run(entry);
    const before = {
      files: files(folder),
      status: status(folder),
      head: git(folder, 'rev-parse', 'HEAD'),
    };
    runKilled(f, script, ...(written ? ['commit', SESSION] : [String(entry)]));
    expect(carnet.applies.locks()).toMatchObject([{ repo: folder }]);

    await serverStart(f);

    expect(files(folder)).toEqual(before.files);
    expect(status(folder)).toBe(before.status);
    expect(git(folder, 'rev-parse', 'HEAD')).toBe(before.head);
    expect(carnet.applies.locks()).toEqual([]);
    expect(carnet.applies.get(entry)!.state).toBe(written ? 'applied' : 'blocked');
    expect(main()).toEqual(mainBefore);
  },
);

test('a folder removed after a cut commit loses no work', async () => {
  const { f, carnet, folder, entry, main, mainBefore } = await toDestination();
  await f.engine.run(entry);
  const tip = () => git(f.repo, 'rev-parse', 'feature/cart');
  const start = tip();
  runKilled(f, at(' commit -q -F ', AFTER), 'commit', SESSION);
  expect(tip()).not.toBe(start);
  rmSync(folder, { recursive: true, force: true });

  await serverStart(f);

  expect(tip()).toBe(start);
  expect(carnet.applies.locks()).toEqual([]);
  const engine = f.newEngine();
  expect(await engine.unapply(SESSION, 'one')).toMatchObject({ done: true });
  expect(await f.apply('one')).toMatchObject({ state: 'applied' });
  expect(await engine.commit(SESSION)).toMatchObject({ done: true });
  expect(git(f.repo, 'show', 'feature/cart:mod.txt')).toContain('line 3 A');
  expect(main()).toEqual(mainBefore);
});

const LOST = {
  deleted: (_: string, folder: string) => rmSync(folder, { recursive: true, force: true }),
  'made again': (repo: string, folder: string) => {
    rmSync(folder, { recursive: true, force: true });
    git(repo, 'worktree', 'add', '-q', '--force', folder, 'feature/cart');
  },
};

test.each(
  Object.entries(LOST).flatMap(([how, lose]) =>
    ['write', 'unapply'].map((during) => [how, during, lose] as const),
  ),
)(
  'a folder %s after a cut %s is not written to, and the work applies again',
  async (how, during, lose) => {
    const { f, carnet, folder, entry, main, mainBefore } = await toDestination();
    if (during === 'unapply') await f.engine.run(entry);
    runKilled(f, PART, ...(during === 'unapply' ? ['unapply', SESSION, 'one'] : [String(entry)]));
    lose(f.repo, folder);

    await serverStart(f);

    expect(carnet.applies.locks()).toEqual([]);
    if (how === 'made again') expect(status(folder)).toBe('');
    if (during === 'unapply') {
      expect(await f.engine.unapply(SESSION, 'one')).toMatchObject({ done: true });
      await f.apply('one');
    } else {
      await f.engine.resolve(SESSION, { agent: 'one', choice: 'retry' });
      await f.engine.advance();
    }
    expect(await f.engine.commit(SESSION)).toMatchObject({ done: true, kept: [] });
    expect(git(f.repo, 'show', 'feature/cart:mod.txt')).toContain('line 3 A');
    expect(main()).toEqual(mainBefore);
  },
);
