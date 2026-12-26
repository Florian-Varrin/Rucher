import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { applyLine } from '../src/index.ts';
import {
  applyRefs,
  git,
  type Fixture,
  makeFixture,
  mark,
  put,
  read,
  SESSION,
} from './apply-fixture.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 30_000 });

const fixtures: Fixture[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) f.dispose();
});

const carnetOf = (f: Fixture) => f.store.workspace('shop');

/** `one` applied once: a line of `mod.txt` and a new file. */
async function applied() {
  const f = makeFixture(['api'], undefined, true);
  fixtures.push(f);
  const space = f.agent('one', { released: true });
  mark(space, 'mod.txt', 5, 'ONE');
  put(space, 'new-one', 'first\n');
  expect(await f.apply('one')).toMatchObject({ state: 'applied' });
  return { f, space };
}

function reviewed(f: Fixture) {
  const space = f.agent('spare');
  carnetOf(f).agents.create(SESSION, {
    name: 'ring',
    task: 't',
    kind: 'implement',
    isolated: space,
    then: [{ kind: 'review', via: 'spawn', loop: { rounds: 2 } }],
  });
}

describe('an agent reworked after its apply', () => {
  test.each<[string, (space: string) => void, (repo: string) => void]>([
    [
      'the same line',
      (space) => mark(space, 'mod.txt', 5, 'AGAIN'),
      (repo) => expect(read(repo, 'mod.txt')).toContain('line 5 ONE AGAIN\n'),
    ],
    [
      'the line next to it',
      (space) => mark(space, 'mod.txt', 6, 'NEXT'),
      (repo) => expect(read(repo, 'mod.txt')).toContain('line 5 ONE\nline 6 NEXT\n'),
    ],
    [
      'a file it created',
      (space) => put(space, 'new-one', 'second\n'),
      (repo) => expect(read(repo, 'new-one')).toBe('second\n'),
    ],
    [
      'a file deleted',
      (space) => rmSync(join(space, 'new-one')),
      (repo) => expect(existsSync(join(repo, 'new-one'))).toBe(false),
    ],
  ])('applies again after a change to %s', async (_what, rework, check) => {
    const { f, space } = await applied();
    mark(f.repo, 'mod.txt', 30, 'USER');
    rework(space);

    expect(await f.apply('one')).toMatchObject({ state: 'applied' });

    check(f.repo);
    expect(read(f.repo, 'mod.txt')).toContain('line 30 USER');
  });

  test.each([false, true])('applies again after a commit, by hand: %s', async (byHand) => {
    const { f, space } = await applied();
    carnetOf(f).agents.update(SESSION, 'one', { status: 'running' });
    if (byHand) {
      git(f.repo, 'add', '-A');
      git(f.repo, 'commit', '-q', '-m', 'mine');
    }
    expect(await f.engine.commit(SESSION, { agents: ['one'], byHand })).toMatchObject({
      done: true,
    });
    mark(space, 'mod.txt', 5, 'AGAIN');
    put(space, 'new-one', 'second\n');

    expect(await f.apply('one')).toMatchObject({ state: 'applied' });

    expect(read(f.repo, 'mod.txt')).toContain('line 5 ONE AGAIN\n');
    expect(read(f.repo, 'new-one')).toBe('second\n');
  });

  test('is taken back whole by one unapply, leaving what another applied above', async () => {
    const { f, space } = await applied();
    const two = f.integrated('two');
    mark(two, 'mod.txt', 20, 'TWO');
    await f.apply('two');
    mark(space, 'mod.txt', 5, 'AGAIN');
    put(space, 'late', 'l\n');
    await f.apply('one');

    expect(await f.engine.unapply(SESSION, 'one')).toMatchObject({ done: true });

    const text = read(f.repo, 'mod.txt');
    expect(text).toContain('line 5\n');
    expect(text).toContain('line 20 TWO');
    expect(existsSync(join(f.repo, 'new-one'))).toBe(false);
    expect(existsSync(join(f.repo, 'late'))).toBe(false);
    expect(carnetOf(f).applies.locks()).toEqual([]);
    expect(
      carnetOf(f)
        .applies.status()[0]!
        .stack.map((entry) => entry.agent),
    ).toEqual(['two']);
    // Nothing of it is applied: the next apply brings everything.
    expect(await f.apply('one')).toMatchObject({ state: 'applied' });
    expect(read(f.repo, 'mod.txt')).toContain('line 5 ONE AGAIN\n');
  });
});

describe('an earlier apply taken back', () => {
  const twice = async () => {
    const { f, space } = await applied();
    put(space, 'second', 's\n');
    await f.apply('one');
    const stack = carnetOf(f).applies.status()[0]!.stack;
    return { f, space, ids: stack.map((entry) => entry.id) };
  };

  test('alone is refused while the later one is applied, so the commit takes both', async () => {
    const { f, space, ids } = await twice();

    await expect(f.engine.unapply(SESSION, 'one', ids[0])).rejects.toThrow(
      'take back that one first, or all of its work',
    );
    expect(await f.apply('one')).toMatchObject({ state: 'applied' });
    expect(await f.engine.commit(SESSION, { agents: ['one'] })).toMatchObject({
      done: true,
      kept: [],
    });

    expect(git(f.repo, 'show', 'HEAD:new-one')).toBe('first\n');
    expect(git(f.repo, 'show', 'HEAD:second')).toBe('s\n');
    expect(existsSync(space)).toBe(false);
  });

  test('the later one first, then the earlier, is allowed', async () => {
    const { f, ids } = await twice();

    expect(await f.engine.unapply(SESSION, 'one', ids[1])).toMatchObject({ done: true });
    expect(await f.engine.unapply(SESSION, 'one', ids[0])).toMatchObject({ done: true });
    await f.apply('one');

    expect(read(f.repo, 'new-one')).toBe('first\n');
    expect(read(f.repo, 'second')).toBe('s\n');
  });

  test('under a blocked one applied anyway, keeps the agent open and names its files', async () => {
    const { f, space } = await applied();
    const [first] = carnetOf(f).applies.status()[0]!.stack;
    f.check('false');
    put(space, 'second', 's\n');
    const second = (await f.apply('one'))!;
    expect(second.state).toBe('blocked');
    await f.engine.unapply(SESSION, 'one', first!.id);
    await f.engine.resolve(SESSION, { agent: 'one', choice: 'apply-anyway' });
    carnetOf(f).agents.update(SESSION, 'one', { status: 'test' });
    f.check('true');

    const result = await f.engine.commit(SESSION, { agents: ['one'] });

    expect(result).toMatchObject({ done: true });
    expect(result.done && result.kept.join()).toMatch(/neither.*mod\.txt.*new-one/);
    expect(carnetOf(f).agents.get(SESSION, 'one')!.status).not.toBe('closed');
    expect(existsSync(join(space, 'new-one'))).toBe(true);
  });

  // Its next apply conflicts with the user, and it takes the merged result up.
  const resolved = async (f: Fixture, space: string, line: number) => {
    mark(f.repo, 'mod.txt', line, 'USER');
    mark(space, 'mod.txt', line, 'MINE');
    const blocked = (await f.apply('one'))!;
    expect(blocked.state).toBe('blocked');
    const agent = carnetOf(f).agents.get(SESSION, 'one')!;
    carnetOf(f).agents.setHarnessRef(agent.id, 'ref-one');
    await f.engine.resolve(SESSION, { agent: 'one', choice: 'send-back' });
    const sides = /<<<<<<<[^\n]*\n[^]*?>>>>>>>[^\n]*\n/g;
    put(space, 'mod.txt', read(space, 'mod.txt').replace(sides, `line ${line} BOTH\n`));
    await f.engine.again(blocked.id);
    f.handIn('one');
    await f.engine.advance();
    expect(carnetOf(f).applies.get(blocked.id)!.state).toBe('applied');
  };

  test.each([1, 2])(
    '%s taken back after hand backs come again, up to the commit',
    async (count) => {
      const { f, space } = await applied();
      await resolved(f, space, 12);
      if (count === 2) {
        put(space, 'second', 's\n');
        await resolved(f, space, 25);
      }

      expect(await f.engine.unapply(SESSION, 'one')).toMatchObject({ done: true });
      expect(existsSync(join(f.repo, 'new-one'))).toBe(false);
      git(f.repo, 'commit', '-q', '-a', '-m', 'user');
      // Nothing still needed may hang on objects no ref keeps.
      git(f.repo, 'gc', '-q', '--prune=now');
      const again = (await f.apply('one'))!;

      expect(again).toMatchObject({ state: 'applied' });
      expect(again.repos[0]!.unwritten).toBeUndefined();
      expect(read(f.repo, 'mod.txt')).toBe(read(space, 'mod.txt'));
      expect(read(f.repo, 'mod.txt')).toContain('line 5 ONE\n');
      expect(read(f.repo, 'new-one')).toBe('first\n');
      if (count === 2) expect(read(f.repo, 'second')).toBe('s\n');

      const result = await f.engine.commit(SESSION, { agents: ['one'] });
      expect(result).toMatchObject({ done: true, kept: [] });
      expect(git(f.repo, 'show', 'HEAD:new-one')).toBe('first\n');
      expect(git(f.repo, 'status', '--porcelain')).toBe('');
      expect(carnetOf(f).agents.get(SESSION, 'one')?.status).toBe('closed');
      expect(existsSync(space)).toBe(false);
      expect(applyRefs(f.repo)).toEqual([]);
    },
  );

  test('a file that cannot come again is named, and the agent stays open', async () => {
    const { f, space } = await applied();
    mark(f.repo, 'mod.txt', 5, 'MORE');
    await resolved(f, space, 12);
    // Undone by the user, so that the apply can be taken back.
    put(f.repo, 'mod.txt', read(f.repo, 'mod.txt').replace(' MORE', ''));
    expect(await f.engine.unapply(SESSION, 'one')).toMatchObject({ done: true });
    git(f.repo, 'commit', '-q', '-a', '-m', 'user');

    const again = (await f.apply('one'))!;

    expect(again).toMatchObject({ state: 'applied', repos: [{ unwritten: ['mod.txt'] }] });
    expect(applyLine(again, { choices: [] })).toContain('not written: mod.txt');
    expect(read(f.repo, 'new-one')).toBe('first\n');
    const result = await f.engine.commit(SESSION, { agents: ['one'] });
    expect(result.done && result.kept.join()).toMatch(/neither.*mod\.txt/);
    expect(existsSync(space)).toBe(true);
  });
});

test('a server killed while it takes back two applies leaves both, and the commit whole', async () => {
  const { f, space } = await applied();
  put(space, 'second', 's\n');
  await f.apply('one');
  f.wrapGit('case " $* " in *" apply --whitespace"*) "$REAL" "$@"; kill -9 $PPID; exit 1;; esac');
  const script = `
    const core = await import(${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)});
    const store = core.openCarnetStore({ env: process.env });
    await new core.ApplyEngine(store, { env: process.env }).unapply(${JSON.stringify(SESSION)}, 'one');
  `;
  const child = spawnSync(
    process.execPath,
    [
      '--experimental-transform-types',
      '--conditions=development',
      '--input-type=module',
      '-e',
      script,
    ],
    { env: f.env, encoding: 'utf8' },
  );
  expect(child.signal).toBe('SIGKILL');
  expect(existsSync(join(f.repo, 'second'))).toBe(false);
  f.env.PATH = process.env.PATH;

  const engine = f.newEngine();
  await engine.recover();

  expect(carnetOf(f).applies.locks()).toEqual([]);
  expect(carnetOf(f).applies.status()[0]!.stack).toHaveLength(2);
  expect(read(f.repo, 'new-one')).toBe('first\n');
  expect(read(f.repo, 'second')).toBe('s\n');
  expect(await engine.commit(SESSION, { agents: ['one'] })).toMatchObject({
    done: true,
    kept: [],
  });
  expect(git(f.repo, 'show', 'HEAD:second')).toBe('s\n');
});

test.each(['answer', 'discussing'] as const)(
  'an agent in %s is refused before its review loop',
  async (status) => {
    const f = makeFixture(['api'], undefined, true);
    fixtures.push(f);
    reviewed(f);
    carnetOf(f).agents.update(SESSION, 'ring', { status });

    expect((await f.engine.refusals(SESSION, ['ring'])).get('ring')).toContain('its review comes');
  },
);

test('an agent still at work is refused until the review loop after it has its hand in', async () => {
  const f = makeFixture(['api'], undefined, true);
  fixtures.push(f);
  reviewed(f);

  expect((await f.engine.refusals(SESSION, ['ring'])).get('ring')).toContain('its review comes');
  f.handIn('ring');
  expect(await f.engine.refusals(SESSION, ['ring'])).toEqual(new Map());
});
