import type { DestinationInput } from '@rucher/protocol';
import { chmodSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import type { CreateAgentInput } from '../src/actions/launch.ts';
import { releaseAgentWorktree, unappliedWork } from '../src/code/agent-worktree.ts';
import {
  applyRefs,
  type Fixture,
  files,
  git,
  indexBytes,
  makeFixture,
  mark,
  put,
  read,
  SESSION,
  status,
} from './apply-fixture.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 30_000 });

const open: Fixture[] = [];
afterEach(() => {
  for (const f of open.splice(0)) f.dispose();
});

const NEW: DestinationInput = { name: 'feature/cart', from: 'main' };

function fixture() {
  const f = makeFixture(['api'], undefined, true);
  open.push(f);
  const carnet = f.store.workspace('shop');
  const launch = (name: string, input: Partial<CreateAgentInput> = { destination: NEW }) =>
    carnet.agents.create(SESSION, {
      name,
      task: `${name} task`,
      kind: 'implement',
      cold: true,
      mission: 'm',
      ...input,
    }).agent.isolatedSpace!;
  const agent = (name: string) => carnet.agents.get(SESSION, name)!;
  const entry = (name: string) => carnet.applies.ofAgent(agent(name).id).at(-1)!;
  const folderOf = (branch = 'feature/cart') =>
    git(f.repo, 'worktree', 'list', '--porcelain')
      .split('\n\n')
      .find((block) => block.split('\n').includes(`branch refs/heads/${branch}`))
      ?.split('\n')[0]
      ?.slice('worktree '.length) as string;
  const head = (ref: string, folder = f.repo) => git(folder, 'rev-parse', ref).trim();
  const branches = () => git(f.repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads');
  const folders = () => git(f.repo, 'worktree', 'list').trim().split('\n').length;
  return { ...f, carnet, launch, agent, entry, folderOf, head, branches, folders };
}

// A pre-commit hook of the repo, shared by all its folders.
function hook(repo: string, script: string) {
  put(repo, '.git/hooks/pre-commit', `#!/bin/sh\n${script}\n`);
  chmodSync(join(repo, '.git/hooks/pre-commit'), 0o755);
}

// The main folder with work of the user's, which nothing may move.
function mainFolder(f: ReturnType<typeof fixture>) {
  mark(f.repo, 'user.txt', 3, 'USER');
  put(f.repo, 'mine.txt', 'mine\n');
  mark(f.repo, 'other.txt', 5, 'STAGED');
  git(f.repo, 'add', 'other.txt');
  status(f.repo);
  const seen = () => ({
    head: f.head('HEAD'),
    branch: git(f.repo, 'branch', '--show-current'),
    index: indexBytes(f.repo).toString('latin1'),
    files: files(f.repo),
  });
  const before = seen();
  return () => expect(seen()).toEqual(before);
}

test('apply, unapply, apply, commit and worktree removal on the destination', async () => {
  const f = fixture();
  const untouched = mainFolder(f);
  const main = f.head('main');
  const work = f.launch('one');
  const folder = f.folderOf();
  mark(work, 'mod.txt', 3, 'ONE');

  expect(await f.apply('one')).toMatchObject({ state: 'applied', repos: [{ repo: folder }] });
  expect(read(folder, 'mod.txt')).toContain('line 3 ONE');
  untouched();

  expect(await f.engine.unapply(SESSION, 'one')).toMatchObject({ done: true });
  expect(status(folder)).toBe('');
  untouched();

  expect(await f.apply('one')).toMatchObject({ state: 'applied' });
  expect(await f.engine.commit(SESSION)).toMatchObject({ done: true, kept: [] });

  expect(f.head('feature/cart^')).toBe(main);
  expect(git(folder, 'log', '-1', '--format=%s').trim()).toBe('one work');
  expect(status(folder)).toBe('');
  expect(f.agent('one').status).toBe('closed');
  expect(existsSync(work)).toBe(false);
  expect(f.branches().trim().split('\n')).toEqual(['feature/cart', 'main']);
  untouched();
});

test('a red check leaves the change on the destination, and cancel takes it out', async () => {
  const f = fixture();
  const untouched = mainFolder(f);
  f.check('false');
  f.byHand();
  mark(f.launch('one'), 'mod.txt', 3, 'ONE');
  const folder = f.folderOf();

  expect(await f.apply('one')).toMatchObject({
    state: 'blocked',
    blocked: [{ repo: folder, cause: 'check' }],
  });
  expect(read(folder, 'mod.txt')).toContain('ONE');
  untouched();

  await f.engine.resolve(SESSION, { agent: 'one', choice: 'cancel' });
  expect(status(folder)).toBe('');
  untouched();
});

test('a conflict with the destination goes back to the agent', async () => {
  const f = fixture();
  const untouched = mainFolder(f);
  const work = f.launch('one');
  const folder = f.folderOf();
  mark(work, 'mod.txt', 3, 'ONE');
  mark(folder, 'mod.txt', 3, 'THEIRS');
  f.carnet.agents.setHarnessRef(f.agent('one').id, 'ref-one');

  expect(await f.apply('one')).toMatchObject({ state: 'blocked' });
  await f.engine.advance();

  expect(f.entry('one').state).toBe('sent-back');
  expect(read(work, 'mod.txt')).toContain('THEIRS');
  expect(read(work, 'mod.txt')).toContain('<<<<<<<');
  expect(read(folder, 'mod.txt')).not.toContain('ONE');
  untouched();
});

test('two jobs on one branch take turns in the same folder', async () => {
  const f = fixture();
  const untouched = mainFolder(f);
  mark(f.launch('one', { destination: NEW, job: 'Cart' }), 'mod.txt', 3, 'ONE');
  const destination = { name: 'feature/cart' };
  mark(f.launch('two', { destination, job: 'Total' }), 'mod.txt', 30, 'TWO');
  const folder = f.folderOf();

  await f.queue('one', 'two');
  await f.engine.advance();

  for (const name of ['one', 'two']) {
    expect(f.entry(name)).toMatchObject({ state: 'applied', repos: [{ repo: folder }] });
  }
  expect(read(folder, 'mod.txt')).toContain('ONE');
  expect(read(folder, 'mod.txt')).toContain('TWO');
  untouched();
});

test('a destination in the main folder shares it with a job without one', async () => {
  const f = fixture();
  mark(f.launch('one', { destination: { name: 'main' }, job: 'Cart' }), 'mod.txt', 3, 'ONE');
  mark(f.launch('two', { job: 'Total' }), 'mod.txt', 30, 'TWO');

  const entries = await f.queue('one', 'two');

  expect(entries.map(({ repos }) => repos[0]!.repo)).toEqual([f.repo, f.repo]);
  await f.engine.advance();
  expect(read(f.repo, 'mod.txt')).toContain('ONE');
  expect(read(f.repo, 'mod.txt')).toContain('TWO');
});

test('a folder that left the destination before the apply is refused', async () => {
  const f = fixture();
  mark(f.launch('one'), 'mod.txt', 3, 'ONE');
  const folder = f.folderOf();
  const [queued] = await f.queue('one');
  git(folder, 'checkout', '-q', '-b', 'elsewhere');

  const refused = await f.engine.run(queued!.id);
  expect(refused).toMatchObject({ state: 'blocked', blocked: [{ cause: 'target' }] });
  expect(refused!.blocked![0]!.lines[0]).toContain('no longer on the destination feature/cart');
  expect(status(folder)).toBe('');
  await f.engine.sweep();
  expect(f.folders()).toBe(3);

  git(folder, 'checkout', '-q', 'feature/cart');
  await f.engine.resolve(SESSION, { agent: 'one', choice: 'retry' });
  await f.engine.advance();
  expect(f.entry('one').state).toBe('applied');
});

test('a folder that left the destination before the commit is refused', async () => {
  const f = fixture();
  mark(f.launch('one'), 'mod.txt', 3, 'ONE');
  const folder = f.folderOf();
  await f.apply('one');
  git(folder, 'checkout', '-q', '-b', 'elsewhere');
  const heads = () => [f.head('feature/cart'), f.head('elsewhere')];
  const before = heads();

  const result = await f.engine.commit(SESSION);

  expect(result).toMatchObject({ done: false, blocked: [{ cause: 'target' }] });
  expect(heads()).toEqual(before);
  expect(f.entry('one').state).toBe('applied');

  git(folder, 'checkout', '-q', 'feature/cart');
  expect(await f.engine.commit(SESSION)).toMatchObject({ done: true });
});

test('work of a destination is not lost by a close, and an empty branch goes', () => {
  const f = fixture();
  git(f.repo, 'checkout', '-q', '-b', 'config');
  put(f.repo, 'config.txt', 'config\n');
  git(f.repo, 'add', '-A');
  git(f.repo, 'commit', '-q', '-m', 'config');
  git(f.repo, 'checkout', '-q', 'main');
  const destination = { name: 'feature/cart', from: 'config' };
  const changed = f.launch('one', { destination, job: 'Cart' });
  const empty = f.launch('two', { destination: { name: 'feature/cart' }, job: 'Cart two' });
  mark(changed, 'mod.txt', 3, 'ONE');

  expect(unappliedWork(f.carnet, f.agent('one'), undefined)).toContain('Nothing was deleted');

  const branch = git(empty, 'branch', '--show-current').trim();
  f.carnet.agents.drop(SESSION, 'two', 'not wanted');
  expect(releaseAgentWorktree(f.carnet, f.agent('two'))).toBe('worktree and branch removed');
  expect(f.branches()).not.toContain(branch);
});

test('a stash made in another folder is not reported as one of a hook', async () => {
  const f = fixture();
  mark(f.launch('one'), 'mod.txt', 3, 'ONE');
  await f.apply('one');
  const stashInMain = `env -u GIT_DIR -u GIT_INDEX_FILE -u GIT_WORK_TREE git -C '${f.repo}'`;
  put(f.repo, 'user.txt', 'dirty\n');
  hook(f.repo, `${stashInMain} stash push -q -m aside\nexit 1`);

  const result = await f.engine.commit(SESSION);

  expect(git(f.repo, 'stash', 'list')).toContain('aside');
  expect(result).toMatchObject({ done: false });
  expect(JSON.stringify(result)).not.toContain('New stashes');
});

const drop = {
  'rm -rf': (_: string, folder: string) => rmSync(folder, { recursive: true, force: true }),
  'worktree remove': (repo: string, folder: string) =>
    git(repo, 'worktree', 'remove', '--force', folder),
};

test('a commit by hand is refused once the folder left the destination', async () => {
  const f = fixture();
  const work = f.launch('one');
  mark(work, 'mod.txt', 3, 'ONE');
  const folder = f.folderOf();
  await f.apply('one');
  git(folder, 'checkout', '-q', '-b', 'elsewhere');
  git(folder, 'commit', '-q', '-a', '-m', 'by hand');

  const result = await f.engine.commit(SESSION, { byHand: true });

  expect(result).toMatchObject({ done: false, blocked: [{ cause: 'target' }] });
  expect(f.entry('one').state).toBe('applied');
  expect(existsSync(work)).toBe(true);
  expect(applyRefs(f.repo)).not.toEqual([]);
});

test.each(Object.entries(drop))(
  'an applied folder lost to %s is never committed, and the work applies again',
  async (_, lose) => {
    const f = fixture();
    const work = f.launch('one');
    mark(work, 'mod.txt', 3, 'ONE');
    const folder = f.folderOf();
    await f.apply('one');
    const refs = applyRefs(f.repo);
    lose(f.repo, folder);

    for (const input of [{}, { byHand: true }]) {
      const result = await f.engine.commit(SESSION, input);
      expect(result).toMatchObject({ done: false, blocked: [{ cause: 'target' }] });
      expect(JSON.stringify(result)).toContain('is missing');
    }
    expect(await f.engine.unapply(SESSION, 'one')).toMatchObject({ done: true });
    expect(f.agent('one').note).toContain('folder is missing');
    expect(existsSync(work)).toBe(true);
    expect(applyRefs(f.repo)).toEqual(expect.arrayContaining(refs));

    expect(await f.apply('one')).toMatchObject({ state: 'applied' });
    expect(read(f.folderOf(), 'mod.txt')).toContain('ONE');
    expect(await f.engine.commit(SESSION)).toMatchObject({ done: true });
    expect(git(f.repo, 'show', 'feature/cart:mod.txt')).toContain('ONE');
  },
);

test('a folder made again by another job does not let the earlier work be committed', async () => {
  const f = fixture();
  mark(f.launch('one', { destination: NEW, job: 'Cart' }), 'mod.txt', 3, 'ONE');
  const folder = f.folderOf();
  await f.apply('one');
  rmSync(folder, { recursive: true, force: true });
  const destination = { name: 'feature/cart' };
  mark(f.launch('two', { destination, job: 'Total' }), 'mod.txt', 30, 'TWO');
  await f.apply('two');

  const result = await f.engine.commit(SESSION);

  expect(result).toMatchObject({ done: false });
  expect(JSON.stringify(result)).toContain('made again');
});

const LOSSES = Object.entries(drop).flatMap(([name, lose]) =>
  (['cancel', 'apply-anyway', 'send-back'] as const).map((choice) => [name, choice, lose] as const),
);

test.each(LOSSES)('a red check whose folder went by %s takes %s', async (_, choice, lose) => {
  const f = fixture();
  f.check('false');
  f.byHand();
  const work = f.launch('one');
  mark(work, 'mod.txt', 3, 'ONE');
  f.carnet.agents.setHarnessRef(f.agent('one').id, 'ref-one');
  const folder = f.folderOf();
  await f.apply('one');
  lose(f.repo, folder);

  await f.engine.resolve(SESSION, { agent: 'one', choice });

  expect(read(work, 'mod.txt')).toContain('ONE');
  if (choice === 'cancel') expect(f.entry('one').state).toBe('cancelled');
  if (choice === 'send-back') expect(f.entry('one').state).toBe('sent-back');
  if (choice === 'apply-anyway' && f.entry('one').blocked?.[0]!.cause === 'target') {
    await f.engine.resolve(SESSION, { agent: 'one', choice: 'retry' });
    await f.engine.advance();
  }
  if (choice === 'apply-anyway') expect(read(f.folderOf(), 'mod.txt')).toContain('ONE');
});

test.each([
  ['with a destination', { destination: NEW }],
  ['without one', {}],
])('a stash a hook made after switching branch is reported, %s', async (_, input) => {
  const f = fixture();
  mark(f.launch('one', input), 'mod.txt', 3, 'ONE');
  await f.apply('one');
  put(f.repo, 'user.txt', 'dirty\n');
  const folder = f.entry('one').repos[0]!.repo;
  put(folder, 'user.txt', 'dirty\n');
  hook(f.repo, 'git checkout -q -b tmp\ngit stash push -q -m aside\nexit 1');

  const result = await f.engine.commit(SESSION);

  expect(JSON.stringify(result)).toContain('New stashes');
});

test('a commit a hook moved to another branch is named', async () => {
  const f = fixture();
  mark(f.launch('one'), 'mod.txt', 3, 'ONE');
  await f.apply('one');
  hook(f.repo, 'git symbolic-ref HEAD refs/heads/tmp');
  git(f.repo, 'branch', 'tmp', 'feature/cart');

  const result = await f.engine.commit(SESSION);

  const stray = f.head('tmp').slice(0, 8);
  expect(JSON.stringify(result)).toContain(`The commit ${stray} landed on tmp`);
});

test('another job is not given a second folder over work left uncommitted', async () => {
  const f = fixture();
  mark(f.launch('one', { destination: NEW, job: 'Cart' }), 'mod.txt', 3, 'ONE');
  const folder = f.folderOf();
  await f.apply('one');
  git(folder, 'checkout', '-q', '-b', 'elsewhere');

  expect(() => f.launch('two', { destination: { name: 'feature/cart' }, job: 'Total' })).toThrow(
    'one of job Cart has applied, uncommitted work',
  );
  expect(f.folders()).toBe(3);
});

test('a queued apply whose folder was removed goes through on retry', async () => {
  const f = fixture();
  mark(f.launch('one'), 'mod.txt', 3, 'ONE');
  const [queued] = await f.queue('one');
  git(f.repo, 'worktree', 'remove', '--force', f.folderOf());
  expect(await f.engine.run(queued!.id)).toMatchObject({ state: 'blocked' });

  await f.engine.resolve(SESSION, { agent: 'one', choice: 'retry' });
  await f.engine.advance();

  expect(f.entry('one').state).toBe('applied');
});

test.each([
  ['taken back', true],
  ['still in the stack', false],
])(
  'work the worktree started from comes along to a folder at another path, %s',
  async (_, unapply) => {
    const f = fixture();
    const work = f.launch('one');
    mark(work, 'mod.txt', 3, 'ONE');
    f.carnet.agents.setHarnessRef(f.agent('one').id, 'ref-one');
    await f.apply('one');
    const folder = f.folderOf();
    mark(work, 'mod.txt', 30, 'TWO');
    mark(folder, 'mod.txt', 30, 'USER');
    await f.apply('one');
    await f.engine.advance();
    expect(f.entry('one').state).toBe('sent-back');
    git(f.repo, 'worktree', 'remove', '--force', folder);
    if (unapply) expect(await f.engine.unapply(SESSION, 'one')).toMatchObject({ done: true });

    put(work, 'mod.txt', git(f.repo, 'show', 'main:mod.txt').replace('line 3\n', 'line 3 ONE\n'));
    const reportPath = join(f.root, 'reports/one.md');
    f.carnet.agents.finish(SESSION, 'one', { reportPath, hasQuestions: false });
    f.handIn('one');
    await f.engine.advance();

    expect(f.entry('one')).toMatchObject({ state: 'applied' });
    expect(f.folderOf()).not.toBe(folder);
    expect(read(f.folderOf(), 'mod.txt')).toContain('line 3 ONE');
  },
);

test.each([
  ['nothing was committed', {}],
  ['only some of it was', { 'other.txt': true }],
])('a commit by hand keeps the work applied where %s', async (_, some) => {
  const f = fixture();
  const work = f.launch('one');
  mark(work, 'mod.txt', 3, 'ONE');
  mark(work, 'other.txt', 3, 'ONE');
  await f.apply('one');
  const folder = f.folderOf();
  for (const path of Object.keys(some)) git(folder, 'commit', '-q', '-m', 'part', path);

  const result = await f.engine.commit(SESSION, { byHand: true });

  expect(JSON.stringify(result)).toContain('feature/cart does not hold its change to mod.txt');
  expect(f.entry('one').state).toBe('applied');
  expect(existsSync(work)).toBe(true);
  expect(applyRefs(f.repo)).not.toEqual([]);

  git(folder, 'commit', '-q', '-a', '-m', 'rest');
  expect(await f.engine.commit(SESSION, { byHand: true })).toMatchObject({ done: true, kept: [] });
  expect(existsSync(work)).toBe(false);
});

test('an empty commit of work the destination does not hold keeps the worktree', async () => {
  const f = fixture();
  const work = f.launch('one');
  mark(work, 'mod.txt', 3, 'ONE');
  const folder = f.folderOf();
  // Already there uncommitted, so the apply writes nothing.
  mark(folder, 'mod.txt', 3, 'ONE');
  await f.apply('one');
  git(folder, 'stash', 'push', '-q');

  const result = await f.engine.commit(SESSION);

  expect(JSON.stringify(result)).toContain('does not hold its change to mod.txt');
  expect(f.entry('one').state).toBe('applied');
  expect(existsSync(work)).toBe(true);
});

test.each([
  ['the server', false],
  ['hand', true],
])(
  'a hook that formats part of the change away does not keep it applied, by %s',
  async (_, byHand) => {
    const f = fixture();
    const work = f.launch('one');
    mark(work, 'mod.txt', 3, 'ONE');
    put(work, 'mod.txt', read(work, 'mod.txt').replace('line 30\n', 'line 30  \n'));
    await f.apply('one');
    const folder = f.folderOf();
    hook(f.repo, "sed -i 's/ *$//' mod.txt\ngit add mod.txt");
    if (byHand) {
      git(folder, 'add', '-A');
      git(folder, 'commit', '-q', '-m', 'by hand');
    }

    expect(await f.engine.commit(SESSION, { byHand })).toMatchObject({ done: true, kept: [] });

    expect(f.entry('one').state).toBe('committed');
    expect(git(f.repo, 'show', 'feature/cart:mod.txt')).toContain('line 3 ONE');
    expect(git(f.repo, 'show', 'feature/cart:mod.txt')).not.toMatch(/ \n/);
  },
);

test('a change a hook formats away whole is committed by the server', async () => {
  const f = fixture();
  const work = f.launch('one');
  mark(work, 'other.txt', 3, 'ONE');
  put(work, 'mod.txt', read(work, 'mod.txt').replace('line 30\n', 'line 30  \n'));
  await f.apply('one');
  hook(f.repo, "sed -i 's/ *$//' mod.txt\ngit add mod.txt");

  expect(await f.engine.commit(SESSION)).toMatchObject({ done: true, kept: [] });
  expect(f.entry('one').state).toBe('committed');
});

test('a queued apply is refused while the folder is in a rebase', async () => {
  const f = fixture();
  mark(f.launch('one'), 'mod.txt', 3, 'ONE');
  mark(f.launch('two', { destination: { name: 'feature/cart' } }), 'mod.txt', 30, 'TWO');
  const folder = f.folderOf();
  await f.apply('one');
  await f.engine.commit(SESSION);
  const [queued] = await f.queue('two');
  mark(f.repo, 'mod.txt', 3, 'THEIRS');
  git(f.repo, 'commit', '-q', '-a', '-m', 'theirs');
  expect(() => git(folder, 'rebase', 'main')).toThrow();
  const said = `${folder} is in the middle of a rebase of feature/cart: finish or abort the rebase there`;

  const refused = await f.engine.run(queued!.id);

  expect(refused).toMatchObject({ state: 'blocked', blocked: [{ cause: 'target' }] });
  expect(refused!.blocked![0]!.lines).toEqual([said]);
});

test('applied work in a folder in a rebase stops the commit and other launches', async () => {
  const f = fixture();
  mark(f.launch('one', { destination: NEW, job: 'Cart' }), 'mod.txt', 3, 'ONE');
  const folder = f.folderOf();
  await f.apply('one');
  mark(f.repo, 'other.txt', 5, 'THEIRS');
  git(f.repo, 'commit', '-q', '-a', '-m', 'theirs');
  git(folder, 'stash', 'push', '-q');
  git(folder, 'commit', '--allow-empty', '-q', '-m', 'empty');
  expect(() => git(folder, 'rebase', '--keep-empty', '--exec', 'false', 'main')).toThrow();
  git(folder, 'stash', 'apply', '-q');

  const result = await f.engine.commit(SESSION);

  expect(result).toMatchObject({ done: false, blocked: [{ cause: 'target' }] });
  expect(JSON.stringify(result)).toContain('is in the middle of a rebase of feature/cart');
  expect(() => f.launch('two', { destination: { name: 'feature/cart' }, job: 'Total' })).toThrow(
    'which is in the middle of a rebase of feature/cart: finish or abort the rebase there, then commit',
  );
});

test('a commit is refused while a rebase is under way, the folder back on the branch', async () => {
  const f = fixture();
  mark(f.launch('one'), 'mod.txt', 3, 'ONE');
  const folder = f.folderOf();
  await f.apply('one');
  git(folder, 'stash', 'push', '-q');
  git(folder, 'commit', '--allow-empty', '-q', '-m', 'empty');
  expect(() => git(folder, 'rebase', '--force-rebase', '--exec', 'false', 'HEAD~1')).toThrow();
  git(folder, 'checkout', '-q', '--ignore-other-worktrees', 'feature/cart');
  git(folder, 'stash', 'apply', '-q');

  const result = await f.engine.commit(SESSION);

  expect(result).toMatchObject({ done: false, blocked: [{ cause: 'target' }] });
  expect(JSON.stringify(result)).toContain('is in the middle of a rebase of feature/cart');
});
