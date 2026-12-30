import { worktreesDirectory } from '@rucher/system';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { gitCleanup } from '../src/index.ts';
import { type Fixture, git, makeFixture, makeRepo, put, read, SESSION } from './apply-fixture.ts';

const open: Fixture[] = [];
afterEach(() => {
  for (const fixture of open.splice(0)) fixture.dispose();
});

function fixture(served = true, repos = ['api']) {
  const f = makeFixture(repos, undefined, served);
  open.push(f);
  const carnet = f.store.workspace('shop');
  const step = (commit: string, name = 'one') =>
    carnet.agents.step(SESSION, { name, step: 'committed', commit });
  const clean = (options = {}) => {
    const lines: string[] = [];
    gitCleanup(carnet, (line) => lines.push(line), options);
    return lines.join('\n');
  };
  return { ...f, carnet, step, clean, status: () => carnet.agents.get(SESSION, 'one')!.status };
}

type Made = ReturnType<typeof fixture>;

const branches = (repo: string) =>
  git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean);

// A change of each sort: edited, new, deleted.
function work(f: Made): string {
  const space = f.integrated('one');
  put(space, 'mod.txt', 'mine\n');
  put(space, 'dir/new.txt', 'new\n');
  rmSync(join(space, 'del.txt'));
  f.handIn('one');
  return space;
}

function byHand(repo: string, left: readonly string[] = []): string {
  if (!left.includes('mod.txt')) put(repo, 'mod.txt', 'mine\n');
  if (!left.includes('dir/new.txt')) put(repo, 'dir/new.txt', 'new\n');
  if (!left.includes('del.txt')) rmSync(join(repo, 'del.txt'));
  return commit(repo);
}

function commit(repo: string): string {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'by hand');
  return git(repo, 'rev-parse', 'HEAD').trim();
}

test('work never applied keeps its worktree, its branch and its agent open', () => {
  const f = fixture();
  const space = work(f);
  const head = git(f.repo, 'rev-parse', 'HEAD').trim();
  for (const said of ['abc1234', head, 'HEAD', '--all']) {
    expect(() => f.step(said)).toThrow(`the work is in ${space}`);
  }
  expect(f.status()).toBe('apply');
  expect(f.carnet.events.hasAgentEvent(f.carnet.agents.get(SESSION, 'one')!.id, 'committed')).toBe(
    false,
  );
  expect(read(space, 'dir/new.txt')).toBe('new\n');
  expect(branches(f.repo)).toHaveLength(2);
});

test('work the server applied goes with the step', async () => {
  const f = fixture();
  const space = work(f);
  const [entry] = await f.queue('one');
  await f.engine.run(entry!.id);
  expect(f.step(commit(f.repo)).released).toBe('worktree and branch removed');
  expect(existsSync(space)).toBe(false);
  expect(branches(f.repo)).toEqual(['main']);
});

test('changes made since the server applied it keep the worktree, and the answer says where', async () => {
  const f = fixture();
  const space = work(f);
  const [entry] = await f.queue('one');
  await f.engine.run(entry!.id);
  const hash = commit(f.repo);
  put(space, 'later.txt', 'later\n');
  expect(f.step(hash).released).toBe(
    `worktree kept: it holds more than what was committed (${space})`,
  );
  expect(read(space, 'later.txt')).toBe('later\n');
});

test.each(['whole', 'short', 'in a sentence'])(
  'work applied by hand goes with the commit that holds it, named %s',
  (how) => {
    const f = fixture();
    put(f.repo, 'user.txt', 'work of the user\n');
    const space = work(f);
    const hash = byHand(f.repo);
    const said = { whole: hash, short: hash.slice(0, 8), 'in a sentence': `${hash} (on main)` }[
      how
    ]!;
    expect(f.step(said).released).toBe('worktree and branch removed');
    expect(f.status()).toBe('closed');
    expect(existsSync(space)).toBe(false);
    expect(branches(f.repo)).toEqual(['main']);
  },
);

test.each(['mod.txt', 'dir/new.txt', 'del.txt'])(
  'a commit without %s closes nothing and names it',
  (path) => {
    const f = fixture();
    const space = work(f);
    const hash = byHand(f.repo, [path]);
    expect(() => f.step(hash)).toThrow(`does not hold the same content for ${path}. Nothing was`);
    expect(existsSync(space)).toBe(true);
    // The rest follows: the later commit holds it all.
    expect(
      f.step(
        byHand(
          f.repo,
          ['del.txt'].filter((left) => left !== path),
        ),
      ).released,
    ).toBe('worktree and branch removed');
  },
);

test('a commit no branch holds is not enough', () => {
  const f = fixture();
  work(f);
  const hash = byHand(f.repo);
  git(f.repo, 'reset', '-q', '--hard', 'HEAD~1');
  expect(() => f.step(hash)).toThrow('names no commit of a branch');
});

test('a worktree with nothing changed goes, whatever the commit', () => {
  const f = fixture();
  put(f.repo, 'user.txt', 'work of the user\n');
  const space = f.integrated('one');
  f.handIn('one');
  expect(f.step('abc1234').released).toBe('worktree and branch removed');
  expect(existsSync(space)).toBe(false);
});

test('work in two repos needs a commit of each', () => {
  const f = fixture(true, ['api', 'web']);
  const [api, web] = f.repos as [string, string];
  const space = f.agent('one', { also: [web], released: true });
  const other = join(worktreesDirectory(f.carnet.workspace!), 'one-0');
  put(space, 'a.txt', 'a\n');
  put(other, 'b.txt', 'b\n');
  f.handIn('one');
  put(api, 'a.txt', 'a\n');
  put(web, 'b.txt', 'b\n');
  const [first, second] = [commit(api), commit(web)];
  expect(() => f.step(first)).toThrow(`the work is in ${other}`);
  f.step(`${first} ${second}`);
  expect([existsSync(space), existsSync(other)]).toEqual([false, false]);
});

test('dropped gives the work up on purpose', () => {
  const f = fixture();
  work(f);
  f.carnet.agents.step(SESSION, { name: 'one', step: 'dropped' });
  expect(f.status()).toBe('closed');
});

test('a terminal session still takes the word of its main', () => {
  const f = fixture(false);
  const space = work(f);
  expect(f.step('abc1234').released).toBe('worktree and branch removed');
  expect(existsSync(space)).toBe(false);
});

// An agent delivering on its own branch, said pushed and in a PR.
function published(f: Made): string {
  const space = join(worktreesDirectory(f.carnet.workspace!), 'cart', 'one');
  git(f.repo, 'worktree', 'add', '-q', '-b', 'rucher/cart/one', space);
  f.carnet.agents.create(SESSION, {
    name: 'one',
    task: 't',
    kind: 'implement',
    isolated: space,
    deliver: { level: 'pr', target: 'own' },
  });
  f.handIn('one');
  put(space, 'a.txt', 'a\n');
  const hash = commit(space);
  f.step(hash);
  f.carnet.agents.step(SESSION, { name: 'one', step: 'pushed' });
  f.carnet.agents.step(SESSION, { name: 'one', step: 'pr', link: 'https://example.invalid/1' });
  return space;
}

test('a branch said pushed stays past an archive until a remote holds its commits', () => {
  const f = fixture();
  const space = published(f);
  expect(f.clean()).toContain('commits that no other branch or remote holds');
  expect(existsSync(space)).toBe(true);
  makeRepo(join(f.root, 'remote'));
  git(f.repo, 'remote', 'add', 'origin', join(f.root, 'remote'));
  git(f.repo, 'push', '-q', 'origin', 'rucher/cart/one');
  expect(f.clean()).toContain('removed rucher/cart/one');
  expect(existsSync(space)).toBe(false);
});

test('a terminal session cleans a branch said to be in a PR as before', () => {
  const f = fixture(false);
  const space = published(f);
  expect(f.clean()).toContain('removed rucher/cart/one');
  expect(existsSync(space)).toBe(false);
});
