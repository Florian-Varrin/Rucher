import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { createAgentWorktree } from '../src/index.ts';
import { WORKTREE_PROVIDER } from '../src/code/agent-worktree.ts';
import { withDeliver } from '../src/code/deliver.ts';
import {
  applyRefs,
  files,
  type Fixture,
  git,
  indexBytes,
  makeFixture,
  mark,
  put,
  read,
  SESSION,
  staged,
  status,
} from './apply-fixture.ts';
import { LONG } from '../../system/tests/patience.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 30_000 });

const fixtures: Fixture[] = [];
const fixture = (repos?: string[]) => {
  const made = makeFixture(repos);
  fixtures.push(made);
  return made;
};
afterEach(() => {
  for (const made of fixtures.splice(0)) made.dispose();
});

const carnetOf = (f: Fixture) => f.store.workspace('shop');
const stack = (f: Fixture, repo = f.repo) =>
  carnetOf(f)
    .applies.repo(repo)
    .stack.map((entry) => entry.agent);
const subjects = (repo: string) => git(repo, 'log', '--format=%s').trim().split('\n');
const head = (repo: string) => git(repo, 'rev-parse', 'HEAD').trim();
const branches = (repo: string) =>
  git(repo, 'branch', '--format=%(refname:short)').trim().split('\n');
const agent = (f: Fixture, name: string) => carnetOf(f).agents.get(SESSION, name);

function hook(repo: string, name: string, script: string): void {
  const path = join(repo, '.git/hooks', name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
}

function state(repo: string) {
  const before = {
    head: head(repo),
    files: files(repo),
    index: indexBytes(repo),
    status: status(repo),
  };
  return () => {
    expect(head(repo)).toBe(before.head);
    expect(files(repo)).toEqual(before.files);
    expect(indexBytes(repo).equals(before.index)).toBe(true);
    expect(status(repo)).toBe(before.status);
  };
}

/** Two agents applied, the second started from what the first left. */
async function stacked(f: Fixture) {
  const one = f.integrated('one');
  mark(one, 'mod.txt', 3, 'ONE');
  put(one, 'new-one', '1\n');
  expect(await f.apply('one')).toMatchObject({ state: 'applied' });
  const two = f.integrated('two');
  mark(two, 'mod.txt', 20, 'TWO');
  put(two, 'new-two', '2\n');
  expect(await f.apply('two')).toMatchObject({ state: 'applied' });
  return { one, two };
}

/** The user's own staged and unstaged work, on files no agent touches and on one they do. */
function userWork(repo: string): void {
  mark(repo, 'user.txt', 2, 'STAGED');
  git(repo, 'add', 'user.txt');
  mark(repo, 'user.txt', 30, 'UNSTAGED');
  mark(repo, 'mod.txt', 35, 'MINE');
  put(repo, 'mine.txt', 'mine\n');
}

describe('where a new worktree starts', () => {
  test('a dependent agent sees what is applied, and its own diff holds only its work', async () => {
    const f = fixture();
    const one = f.integrated('one');
    mark(one, 'mod.txt', 3, 'ONE');
    put(one, 'new-one', '1\n');
    await f.apply('one');
    mark(f.repo, 'user.txt', 2, 'USER');

    const two = f.integrated('two');

    expect(read(two, 'mod.txt')).toContain('line 3 ONE');
    expect(read(two, 'new-one')).toBe('1\n');
    expect(read(two, 'user.txt')).toContain('line 2 USER');
    expect(status(two)).toBe('');
    mark(two, 'mod.txt', 20, 'TWO');
    expect(git(two, 'diff', '--name-only').trim()).toBe('mod.txt');
    expect(git(two, 'diff')).not.toContain('+line 3 ONE');
  });

  test('only for work delivered to the checkout, else from the commit', () => {
    const f = fixture();
    put(f.repo, 'loose.txt', 'loose\n');
    const carnet = carnetOf(f);
    const provide = (name: string, deliver?: { level: 'commit'; target: 'own' }) =>
      WORKTREE_PROVIDER.provide(carnet, SESSION, { name, kind: 'implement', deliver });

    const main = provide('a');
    const own = provide('b', { level: 'commit', target: 'own' });

    expect(existsSync(join(main.path, 'loose.txt'))).toBe(true);
    expect(main.data.baseCommit).not.toBe(head(f.repo));
    expect(existsSync(join(own.path, 'loose.txt'))).toBe(false);
    expect(own.data.baseCommit).toBe(head(f.repo));
  });

  test('a clean checkout gives its own commit, and leaves the index alone', () => {
    const f = fixture();
    const index = indexBytes(f.repo);
    const made = createAgentWorktree(carnetOf(f), SESSION, {
      name: 'a',
      kind: 'implement',
      integrated: true,
    });
    expect(made.base).toBe(head(f.repo));
    expect(indexBytes(f.repo).equals(index)).toBe(true);
  });

  test('unmerged files refuse the worktree', () => {
    const f = fixture();
    git(f.repo, 'checkout', '-q', '-b', 'side');
    mark(f.repo, 'mod.txt', 3, 'SIDE');
    git(f.repo, 'commit', '-q', '-a', '-m', 'side');
    git(f.repo, 'checkout', '-q', 'main');
    mark(f.repo, 'mod.txt', 3, 'MAIN');
    git(f.repo, 'commit', '-q', '-a', '-m', 'main');
    expect(() => git(f.repo, 'merge', 'side')).toThrow();

    expect(() => f.integrated('a')).toThrow(/unmerged files/);
    expect(branches(f.repo)).toEqual(['main', 'side']);
  });
});

describe('a commit of the stack', () => {
  test("makes one commit per agent and leaves the user's work as it was", async () => {
    const f = fixture();
    const worktrees = await stacked(f);
    userWork(f.repo);
    const kept = { files: files(f.repo), staged: staged(f.repo) };

    const result = await f.engine.commit(SESSION);

    expect(result).toMatchObject({ done: true, kept: [] });
    expect(subjects(f.repo)).toEqual(['two work', 'one work', 'base']);
    expect(git(f.repo, 'log', '-1', '--format=%an').trim()).not.toBe('Rucher');
    expect(files(f.repo)).toEqual(kept.files);
    expect(staged(f.repo)).toBe(kept.staged);
    expect(git(f.repo, 'diff', '--name-only').trim().split('\n')).toEqual(['mod.txt', 'user.txt']);
    expect(status(f.repo)).toBe(' M mod.txt\nMM user.txt\n?? mine.txt\n');
    expect(git(f.repo, 'show', 'HEAD:mod.txt')).not.toContain('MINE');
    expect(stack(f)).toEqual([]);
    expect(applyRefs(f.repo)).toEqual([]);
    expect(carnetOf(f).applies.locks()).toEqual([]);
    expect(agent(f, 'one')!.status).toBe('closed');
    expect(agent(f, 'two')!.status).toBe('closed');
    expect(existsSync(worktrees.one)).toBe(false);
    expect(existsSync(worktrees.two)).toBe(false);
    expect(branches(f.repo)).toEqual(['main']);
  });

  test('with a message, makes one commit of them', async () => {
    const f = fixture();
    await stacked(f);
    await f.engine.commit(SESSION, { message: 'both' });
    expect(subjects(f.repo)).toEqual(['both', 'base']);
    expect(status(f.repo)).toBe('');
  });

  test('of one agent keeps the other in the stack', async () => {
    const f = fixture();
    const worktrees = await stacked(f);

    await f.engine.commit(SESSION, { agents: ['two'] });

    expect(subjects(f.repo)).toEqual(['two work', 'base']);
    expect(git(f.repo, 'show', 'HEAD:mod.txt')).not.toContain('ONE');
    expect(stack(f)).toEqual(['one']);
    expect(status(f.repo)).toBe(' M mod.txt\n?? new-one\n');
    expect(existsSync(worktrees.one)).toBe(true);
    expect(existsSync(worktrees.two)).toBe(false);
  });

  test('a refusing hook leaves the stack and the repo as before, and is quoted', async () => {
    const f = fixture();
    const worktrees = await stacked(f);
    userWork(f.repo);
    hook(
      f.repo,
      'commit-msg',
      'grep -q "two work" "$1" && { echo "no twos here" >&2; exit 1; }\nexit 0',
    );
    const unchanged = state(f.repo);
    const refs = applyRefs(f.repo);

    const result = await f.engine.commit(SESSION);

    expect(result).toMatchObject({ done: false, blocked: [{ repo: f.repo }] });
    expect(JSON.stringify(result)).toContain('no twos here');
    unchanged();
    expect(stack(f)).toEqual(['one', 'two']);
    expect(applyRefs(f.repo)).toEqual(refs);
    expect(carnetOf(f).applies.locks()).toEqual([]);
    expect(agent(f, 'one')!.status).toBe('test');
    expect(existsSync(worktrees.one)).toBe(true);
  });

  test("the user's hooks see what is committed, and what they change is committed", async () => {
    const f = fixture();
    await stacked(f);
    userWork(f.repo);
    hook(
      f.repo,
      'pre-commit',
      'git diff --cached --name-only >> .git/seen\nprintf "formatted\\n" > new-one; git add new-one',
    );

    await f.engine.commit(SESSION, { message: 'both' });

    expect(read(f.repo, '.git/seen')).toBe('mod.txt\nnew-one\nnew-two\n');
    expect(git(f.repo, 'show', 'HEAD:new-one')).toBe('formatted\n');
    expect(git(f.repo, 'diff', '--cached', '--name-only').trim()).toBe('user.txt');
  });

  test('a stash a refusing hook leaves is named once', async () => {
    const f = fixture();
    await stacked(f);
    userWork(f.repo);
    hook(f.repo, 'pre-commit', 'git stash push -q --keep-index; exit 1');

    const result = await f.engine.commit(SESSION);

    const left = git(f.repo, 'stash', 'list', '--format=%H').trim();
    expect(JSON.stringify(result).split(left)).toHaveLength(2);
  });

  test('a hook that changes a file and refuses has the file named', async () => {
    const f = fixture();
    await stacked(f);
    hook(f.repo, 'pre-commit', 'echo formatted > new-one; exit 1');
    const at = head(f.repo);

    const result = await f.engine.commit(SESSION);

    expect(result).toMatchObject({ done: false, blocked: [{ files: ['new-one'] }] });
    expect(head(f.repo)).toBe(at);
    expect(stack(f)).toEqual(['one', 'two']);
  });

  test("is refused when it cannot be made without the user's own lines", async () => {
    const f = fixture();
    mark(f.repo, 'mod.txt', 10, 'USER');
    const one = f.integrated('one');
    mark(one, 'mod.txt', 10, 'ONE');
    await f.apply('one');
    const unchanged = state(f.repo);

    const result = await f.engine.commit(SESSION);

    expect(result).toMatchObject({
      done: false,
      blocked: [{ cause: 'conflict', files: ['mod.txt'] }],
    });
    unchanged();
    expect(stack(f)).toEqual(['one']);
    expect(carnetOf(f).applies.locks()).toEqual([]);
  });

  test('of what the user committed by hand makes no commit', async () => {
    const f = fixture();
    await stacked(f);
    git(f.repo, 'add', '-A');
    git(f.repo, 'commit', '-q', '-m', 'by hand');

    const result = await f.engine.commit(SESSION);

    expect(result).toMatchObject({ done: true });
    expect(subjects(f.repo)).toEqual(['by hand', 'base']);
    expect(stack(f)).toEqual([]);
  });

  test('the ok empties the stack without a commit', async () => {
    const f = fixture();
    const worktrees = await stacked(f);
    const unchanged = state(f.repo);

    const result = await f.engine.commit(SESSION, { byHand: true });

    expect(result).toMatchObject({ done: true, kept: [] });
    unchanged();
    expect(stack(f)).toEqual([]);
    expect(applyRefs(f.repo)).toEqual([]);
    expect(existsSync(worktrees.one)).toBe(false);
    expect(branches(f.repo)).toEqual(['main']);
  });

  test('keeps a worktree that holds more than what was committed', async () => {
    const f = fixture();
    const one = f.integrated('one');
    put(one, 'new-one', '1\n');
    await f.apply('one');
    put(one, 'later', 'later\n');

    const result = await f.engine.commit(SESSION);

    expect(result).toMatchObject({ done: true, kept: [expect.stringContaining('one: kept')] });
    expect(existsSync(one)).toBe(true);
    expect(agent(f, 'one')!.status).toBe('test');
    expect(stack(f)).toEqual([]);
  });
});

// What a commit must leave of the user's history, whatever its hooks do.
describe('a commit and hooks that move things', () => {
  async function onUserCommit() {
    const f = fixture();
    put(f.repo, 'committed.txt', 'user\n');
    git(f.repo, 'add', '-A');
    git(f.repo, 'commit', '-q', '-m', 'USER COMMIT');
    await stacked(f);
    return f;
  }

  test.each([
    ['stashes', 'git stash push -q --keep-index; git stash pop -q; exit 1'],
    ['resets', 'git reset -q; exit 1'],
  ])("a refusing hook that %s keeps the user's last commit", async (_, script) => {
    const f = await onUserCommit();
    hook(f.repo, 'pre-commit', script);
    const at = head(f.repo);

    expect(await f.engine.commit(SESSION)).toMatchObject({ done: false });

    expect(head(f.repo)).toBe(at);
    expect(subjects(f.repo)).toEqual(['USER COMMIT', 'base']);
    expect(stack(f)).toEqual(['one', 'two']);
    expect(carnetOf(f).applies.locks()).toEqual([]);
  });

  test('a pushed commit stays when the next one is refused, and is said', async () => {
    const f = await onUserCommit();
    const remote = join(f.root, 'remote.git');
    git(f.root, 'init', '-q', '--bare', remote);
    git(f.repo, 'remote', 'add', 'origin', remote);
    hook(f.repo, 'post-commit', 'git push -q origin main');
    hook(f.repo, 'commit-msg', 'grep -q "two work" "$1" && exit 1; exit 0');

    const result = await f.engine.commit(SESSION);

    expect(JSON.stringify(result)).toContain('already on a remote');
    expect(subjects(f.repo)).toEqual(['one work', 'USER COMMIT', 'base']);
    expect(head(f.repo)).toBe(git(f.repo, 'rev-parse', 'origin/main').trim());
    expect(git(f.repo, 'diff', '--cached', '--name-only')).toBe('');
    expect(stack(f)).toEqual(['one', 'two']);

    rmSync(join(f.repo, '.git/hooks/commit-msg'));
    rmSync(join(f.repo, '.git/hooks/post-commit'));
    expect(await f.engine.commit(SESSION)).toMatchObject({ done: true });
    expect(subjects(f.repo)).toEqual(['two work', 'one work', 'USER COMMIT', 'base']);
  });

  test.each([
    ['every staged file again', 'git diff --cached --name-only | xargs git add', ['mod.txt']],
    ['everything', 'git add -A', ['mine.txt', 'mod.txt', 'user.txt']],
  ])("a hook that stages %s does not commit the user's lines", async (_, script, taken) => {
    const f = fixture();
    await stacked(f);
    userWork(f.repo);
    hook(f.repo, 'pre-commit', script);
    const unchanged = state(f.repo);

    const result = await f.engine.commit(SESSION, { message: 'both' });

    expect(result).toMatchObject({ done: false, blocked: [{ files: taken }] });
    unchanged();
    expect(stack(f)).toEqual(['one', 'two']);
  });

  test('a hook that switches branch once committed is undone on the branch', async () => {
    const f = await onUserCommit();
    const at = head(f.repo);
    hook(
      f.repo,
      'post-commit',
      'git branch elsewhere HEAD^ && git symbolic-ref HEAD refs/heads/elsewhere',
    );

    const result = await f.engine.commit(SESSION, { agents: ['two'] });

    expect(result).toMatchObject({ done: false });
    expect(git(f.repo, 'rev-parse', 'main').trim()).toBe(at);
    expect(stack(f)).toEqual(['one', 'two']);
  });

  test('a commit under way is left to end when the engine stops, and no other starts', async () => {
    const f = fixture();
    await stacked(f);
    userWork(f.repo);
    hook(
      f.repo,
      'pre-commit',
      'git stash push -q --keep-index; touch .git/held; while [ -d .git ] && [ ! -e .git/go ]; do sleep 0.05; done; git stash pop -q',
    );
    const before = { files: files(f.repo), head: head(f.repo) };

    const commit = f.engine.commit(SESSION);
    await vi.waitFor(() => expect(existsSync(join(f.repo, '.git/held'))).toBe(true), 10_000);
    const stopping = f.engine.stop();
    writeFileSync(join(f.repo, '.git/go'), '');
    await stopping;

    expect(await commit).toMatchObject({ done: false });
    expect(files(f.repo)).toEqual(before.files);
    expect(head(f.repo)).toBe(before.head);
  });
});

describe('a worktree holding more than was committed', () => {
  test('survives the committed step that follows', async () => {
    const f = fixture();
    const one = f.integrated('one');
    put(one, 'new-one', '1\n');
    await f.apply('one');
    put(one, 'extra', 'extra\n');
    git(one, 'add', 'extra');
    git(one, 'commit', '-q', '-m', 'extra');
    put(one, 'later', 'later\n');
    await f.engine.commit(SESSION);

    const step = carnetOf(f).agents.step(SESSION, {
      name: 'one',
      step: 'committed',
      commit: 'abc',
    });

    expect(step.released).toContain('worktree kept');
    expect(read(one, 'later')).toBe('later\n');
    expect(branches(f.repo)).toHaveLength(2);
  });

  test('its branch is never published, nor taken to a branch of its own', async () => {
    const f = fixture();
    put(f.repo, 'secret.env', 'secret\n');
    const made = f.integrated('one');
    const carnet = carnetOf(f);
    const kind = carnet.kindDefinition('implement');

    expect(() => withDeliver(carnet, 'one', kind, made, { level: 'pr', target: 'own' })).toThrow(
      /uncommitted work/,
    );
    expect(WORKTREE_PROVIDER.unpublishable(agent(f, 'one')!)).toBe(true);
  });
});

describe('an unapply', () => {
  test('of the middle entry leaves the others', async () => {
    const f = fixture();
    await stacked(f);
    const three = f.integrated('three');
    mark(three, 'mod.txt', 37, 'THREE');
    await f.apply('three');
    userWork(f.repo);
    const index = indexBytes(f.repo);
    const refs = applyRefs(f.repo).length;

    const result = await f.engine.unapply(SESSION, 'two');

    expect(result).toMatchObject({ done: true, entry: { agent: 'two', state: 'unapplied' } });
    expect(read(f.repo, 'mod.txt')).toContain('line 3 ONE');
    expect(read(f.repo, 'mod.txt')).toContain('line 37 THREE');
    expect(read(f.repo, 'mod.txt')).toContain('line 35 MINE');
    expect(read(f.repo, 'mod.txt')).not.toContain('TWO');
    expect(existsSync(join(f.repo, 'new-two'))).toBe(false);
    expect(indexBytes(f.repo).equals(index)).toBe(true);
    expect(stack(f)).toEqual(['one', 'three']);
    expect(applyRefs(f.repo).length).toBeLessThan(refs);
    expect(carnetOf(f).applies.locks()).toEqual([]);
    expect(agent(f, 'two')!.status).toBe('apply');
  });

  test('that does not reverse cleanly names the files and changes nothing', async () => {
    const f = fixture();
    await stacked(f);
    put(f.repo, 'new-one', 'rewritten\n');
    const unchanged = state(f.repo);
    const refs = applyRefs(f.repo);

    const result = await f.engine.unapply(SESSION, 'one');

    expect(result).toMatchObject({ done: false, blocked: [{ files: ['new-one'] }] });
    unchanged();
    expect(applyRefs(f.repo)).toEqual(refs);
    expect(stack(f)).toEqual(['one', 'two']);
    expect(carnetOf(f).applies.locks()).toEqual([]);
  });
});

describe('two repos', () => {
  async function both() {
    const f = fixture(['api', 'web']);
    const [api, web] = f.repos as [string, string];
    const one = f.agent('one', { also: [web], released: true });
    mark(one, 'mod.txt', 3, 'API');
    mark(join(one, '../one-0'), 'mod.txt', 3, 'WEB');
    expect(await f.apply('one')).toMatchObject({ state: 'applied' });
    return { f, api, web };
  }

  test('are committed together', async () => {
    const { f, api, web } = await both();
    expect(await f.engine.commit(SESSION)).toMatchObject({ done: true, kept: [] });
    expect(subjects(api)).toEqual(['one work', 'base']);
    expect(subjects(web)).toEqual(['one work', 'base']);
    expect(branches(api)).toEqual(['main']);
    expect(branches(web)).toEqual(['main']);
  });

  test('or neither, when the hook of the second refuses', async () => {
    const { f, api, web } = await both();
    hook(web, 'pre-commit', 'exit 1');
    const unchanged = [state(api), state(web)];
    expect(await f.engine.commit(SESSION)).toMatchObject({ done: false });
    for (const check of unchanged) check();
    expect(carnetOf(f).applies.locks()).toEqual([]);
  });

  test('are unapplied together, or neither', async () => {
    const { f, api, web } = await both();
    const wrote = read(web, 'mod.txt');
    mark(web, 'mod.txt', 3, 'AGAIN');
    const unchanged = state(api);
    expect(await f.engine.unapply(SESSION, 'one')).toMatchObject({ done: false });
    unchanged();

    put(web, 'mod.txt', wrote);
    expect(await f.engine.unapply(SESSION, 'one')).toMatchObject({ done: true });
    expect(status(api)).toBe('');
    expect(status(web)).toBe('');
  });
});

test('a commit by entry takes its agent only, not a dropped one of the same name', async () => {
  const f = fixture();
  const first = f.agent('one');
  put(first, 'dropped-work', '1\n');
  await f.apply('one');
  carnetOf(f).agents.drop(SESSION, 'one', 'not wanted');
  const second = join(f.root, 'worktrees', 'again');
  git(f.repo, 'worktree', 'add', '-q', '-b', 'rucher/s/again', second, 'HEAD');
  carnetOf(f).agents.start(SESSION, {
    name: 'one',
    kind: 'implement',
    task: 'again',
    isolatedSpace: second,
    providerData: { baseCommit: head(f.repo) },
  });
  put(second, 'new-work', '2\n');
  await f.apply('one');
  const entries = () => carnetOf(f).applies.repo(f.repo).stack;
  const [dropped, latest] = entries();

  const result = await f.engine.commit(SESSION, { id: latest!.id });

  expect(result).toMatchObject({ done: true });
  expect(git(f.repo, 'show', '--name-only', '--format=', 'HEAD').trim()).toBe('new-work');
  expect(entries().map((entry) => entry.id)).toEqual([dropped!.id]);
  await expect(f.engine.commit(SESSION, { id: latest!.id })).rejects.toThrow(
    'one has no applied changes to commit',
  );
  await expect(f.engine.unapply(SESSION, 'one', dropped!.id)).resolves.toMatchObject({
    done: true,
  });
});

describe('apply.check before a commit', () => {
  // Each run is counted; it fails while `red` is there.
  function counted(f: Fixture) {
    f.check(`echo run >> '${f.root}/runs'; test ! -e '${f.root}/red'`);
    return () => read(f.root, 'runs').split('\n').length - 1;
  }

  test('does not run again when nothing changed since it passed', async () => {
    const f = fixture();
    const runs = counted(f);
    await stacked(f);
    expect(runs()).toBe(2);

    expect(await f.engine.commit(SESSION, { agents: ['two'] })).toMatchObject({ done: true });
    expect(await f.engine.commit(SESSION)).toMatchObject({ done: true });

    expect(runs()).toBe(2);
  });

  test('runs again after a change, and a red one commits nothing', async () => {
    const f = fixture();
    const runs = counted(f);
    await stacked(f);
    mark(f.repo, 'other.txt', 2, 'SINCE');
    put(f.root, 'red', '');
    const unchanged = state(f.repo);

    const result = await f.engine.commit(SESSION);

    expect(result).toMatchObject({ done: false, blocked: [{ repo: f.repo, cause: 'check' }] });
    expect(!result.done && result.blocked![0]!.lines.join('\n')).toContain('failed with 1');
    unchanged();
    expect(stack(f)).toEqual(['one', 'two']);
    expect(carnetOf(f).applies.locks()).toEqual([]);
    expect(await f.engine.commit(SESSION, { byHand: true })).toMatchObject({ done: true });
    expect(runs()).toBe(3);
  });

  test('a green one at the commit is kept for the next', async () => {
    const f = fixture();
    const runs = counted(f);
    await stacked(f);
    mark(f.repo, 'other.txt', 2, 'SINCE');

    expect(await f.engine.commit(SESSION, { agents: ['one'] })).toMatchObject({ done: true });
    expect(await f.engine.commit(SESSION)).toMatchObject({ done: true });

    expect(runs()).toBe(3);
  });

  test('is not asked of work committed by hand, so a commit after a red one clears it', async () => {
    const f = fixture();
    const runs = counted(f);
    await stacked(f);
    mark(f.repo, 'other.txt', 2, 'SINCE');
    put(f.root, 'red', '');
    expect(await f.engine.commit(SESSION)).toMatchObject({ done: false });
    git(f.repo, 'add', '-A');
    git(f.repo, 'commit', '-qm', 'by hand');

    expect(await f.engine.commit(SESSION)).toMatchObject({ done: true });

    expect(stack(f)).toEqual([]);
    expect(subjects(f.repo)[0]).toBe('by hand');
    expect(runs()).toBe(3);
  });

  test('holds nothing while it waits for room, and lets byHand through', async () => {
    const f = fixture();
    counted(f);
    await stacked(f);
    mark(f.repo, 'other.txt', 2, 'SINCE');
    // No room until the check is given up.
    const engine = f.newEngine({
      room: (_entry, _command, signal, run, waits) => {
        waits?.('the machine is full');
        return new Promise((resolve) => signal.addEventListener('abort', () => resolve(run())));
      },
    });
    const commit = engine.commit(SESSION);
    await vi.waitFor(() => {
      const [entry] = carnetOf(f).applies.repo(f.repo).stack;
      expect(engine.waitingOn(entry!.id)).toMatchObject({ reason: 'the machine is full' });
    }, LONG);
    expect(carnetOf(f).applies.locks()).toEqual([]);
    expect(await engine.commit(SESSION)).toMatchObject({
      done: false,
      busy: true,
      waiting: { reason: 'the machine is full' },
    });

    expect(await engine.commit(SESSION, { byHand: true })).toMatchObject({ done: true });

    expect(await commit).toMatchObject({
      done: false,
      blocked: [
        { lines: ['Given up for a commit by hand: commit again if its work is still applied'] },
      ],
    });
    expect(stack(f)).toEqual([]);
  });

  test('commits once there is room, but not a stack that changed meanwhile', async () => {
    const f = fixture();
    counted(f);
    await stacked(f);
    mark(f.repo, 'other.txt', 2, 'SINCE');
    let go: (() => void) | undefined;
    const engine = f.newEngine({
      room: (_entry, _command, _signal, run) =>
        new Promise((resolve) => (go = () => resolve(run()))),
    });

    const commit = engine.commit(SESSION);
    await vi.waitFor(() => expect(go).toBeDefined(), LONG);
    expect(await f.engine.unapply(SESSION, 'two')).toMatchObject({ done: true });
    go!();
    expect(await commit).toMatchObject({ done: false, blocked: [{ cause: 'target' }] });
    expect(subjects(f.repo)).toEqual(['base']);

    // What the check passed on is still there, so no room is asked again.
    expect(await engine.commit(SESSION)).toMatchObject({ done: true });
  });
});

test('a verification started by hand is told to start from the uncommitted work', () => {
  const f = fixture();
  put(f.repo, 'loose.txt', 'loose\n');
  let said = '';
  try {
    carnetOf(f).agents.create(SESSION, {
      name: 'check',
      task: 't',
      kind: 'verify',
      mission: 'Check the cart',
    });
  } catch (error) {
    said = (error as Error).message;
  }

  const base = /base_commit: ([0-9a-f]{40})/.exec(said)![1]!;
  expect(said).toContain(` ${base})`);
  expect(git(f.repo, 'show', `${base}:loose.txt`)).toBe('loose\n');
});
