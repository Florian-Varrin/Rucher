import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { pendingItems } from '../src/pending.ts';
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
  status,
} from './apply-fixture.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 30_000 });

const fixtures: Fixture[] = [];
afterEach(() => {
  for (const made of fixtures.splice(0)) made.dispose();
});

const fixture = () => {
  const made = makeFixture(['api'], undefined, true);
  fixtures.push(made);
  return made;
};
const carnetOf = (f: Fixture) => f.store.workspace('shop');
const agent = (f: Fixture, name: string) => carnetOf(f).agents.get(SESSION, name)!;
const entry = (f: Fixture, id: number) => carnetOf(f).applies.get(id)!;
const waiting = (f: Fixture) => pendingItems(carnetOf(f), SESSION, []);
const resumable = (f: Fixture, name: string) =>
  carnetOf(f).agents.setHarnessRef(agent(f, name).id, `ref-${name}`);

function snapshot(repo: string) {
  const before = { files: files(repo), index: indexBytes(repo), status: status(repo) };
  return () => {
    expect(files(repo)).toEqual(before.files);
    expect(indexBytes(repo).equals(before.index)).toBe(true);
    expect(status(repo)).toBe(before.status);
  };
}

/** The agent's work as it hands in again, in a turn that ends. */
function handsIn(f: Fixture, name: string) {
  carnetOf(f).agents.update(SESSION, name, { status: 'running' });
  const reportPath = join(f.root, 'reports', `${name}.md`);
  put(f.root, `reports/${name}.md`, '## Done\n\n- x\n\n## Commit message\n\nwork\n');
  carnetOf(f).agents.finish(SESSION, name, { reportPath, hasQuestions: false });
  if (agent(f, name).pendingStatus) carnetOf(f).agents.turnEnded(agent(f, name).id);
}

/** `one` and `two` queued in that order; `one` cannot go, over a line the user changed. */
async function conflicting(f: Fixture) {
  f.byHand();
  const one = f.agent('one');
  mark(one, 'mod.txt', 3, 'ONE');
  const two = f.agent('two');
  put(two, 'new-two', '2\n');
  mark(f.repo, 'mod.txt', 3, 'USER');
  put(f.repo, 'mine', 'mine\n');
  resumable(f, 'one');
  const [first, second] = await f.queue('one', 'two');
  expect(await f.engine.run(first!.id)).toMatchObject({
    state: 'blocked',
    blocked: [{ cause: 'conflict', files: ['mod.txt'] }],
  });
  return { one, two, first: first!.id, second: second!.id };
}

/** `one` written, then refused by the check, with `two` behind it. */
async function failing(f: Fixture) {
  const one = f.agent('one');
  mark(one, 'mod.txt', 3, 'ONE');
  put(one, 'new-one', '1\n');
  const two = f.agent('two');
  put(two, 'new-two', '2\n');
  mark(f.repo, 'mod.txt', 30, 'USER');
  put(f.repo, 'mine', 'mine\n');
  resumable(f, 'one');
  f.check('echo broken; test ! -e new-one');
  const clean = snapshot(f.repo);
  const [first, second] = await f.queue('one', 'two');
  expect(await f.engine.run(first!.id)).toMatchObject({
    state: 'blocked',
    blocked: [{ cause: 'check' }],
  });
  return { one, two, first: first!.id, second: second!.id, clean };
}

const choose = (f: Fixture, choice: 'send-back' | 'apply-anyway' | 'retry' | 'cancel') =>
  f.engine.resolve(SESSION, { agent: 'one', choice });

describe('after a conflict', () => {
  test('the item offers the three choices, send back first', async () => {
    const f = fixture();
    await conflicting(f);

    expect(waiting(f).find((item) => item.agent === 'one')).toMatchObject({
      type: 'apply',
      title: "one's apply is blocked: a conflict",
      options: [
        { id: 'apply:send-back', recommended: true },
        { id: 'apply:apply-anyway' },
        { id: 'apply:cancel' },
      ],
    });
  });

  test('send back puts the conflict in the agent, which is applied once it hands in', async () => {
    const f = fixture();
    const { one, first, second } = await conflicting(f);
    const untouched = snapshot(f.repo);

    const { effects } = await choose(f, 'send-back');

    untouched();
    expect(entry(f, first).state).toBe('sent-back');
    expect(read(one, 'mod.txt')).toContain('<<<<<<<');
    expect(effects).toMatchObject([{ type: 'wake', agent: agent(f, 'one').id }]);
    expect(agent(f, 'one').status).toBe('running');
    await f.engine.advance();
    expect(entry(f, first).state).toBe('sent-back');
    expect(entry(f, second).state).toBe('queued');

    put(one, 'mod.txt', read(f.repo, 'mod.txt').replace('line 3 USER', 'line 3 BOTH'));
    handsIn(f, 'one');
    f.handIn('two');
    await f.engine.advance();

    expect(entry(f, first).state).toBe('applied');
    expect(entry(f, second).state).toBe('applied');
    expect(read(f.repo, 'mod.txt')).toContain('line 3 BOTH');
    expect(read(f.repo, 'mine')).toBe('mine\n');
  });

  test('handed in again, no item asks for anything while the apply waits to be taken up', async () => {
    const f = fixture();
    const { one, first } = await conflicting(f);
    await choose(f, 'send-back');
    put(one, 'mod.txt', read(f.repo, 'mod.txt').replace('line 3 USER', 'line 3 BOTH'));
    handsIn(f, 'one');

    expect(entry(f, first).state).toBe('sent-back');
    expect(waiting(f).filter((item) => item.agent === 'one')).toEqual([]);
  });

  test('one the server cannot take up says why in its item', async () => {
    const f = fixture();
    const { one, first } = await conflicting(f);
    await choose(f, 'send-back');
    handsIn(f, 'one');
    rmSync(one, { recursive: true, force: true });
    await f.engine.advance();

    expect(entry(f, first).state).toBe('sent-back');
    expect(waiting(f).find((item) => item.agent === 'one')).toMatchObject({
      title: "one's apply could not be taken up",
      text: expect.stringContaining('The server could not take up the apply: '),
    });
  });

  test('markers left by the agent block again', async () => {
    const f = fixture();
    const { first } = await conflicting(f);
    await choose(f, 'send-back');

    handsIn(f, 'one');
    await f.engine.advance();

    expect(entry(f, first)).toMatchObject({
      state: 'blocked',
      blocked: [{ cause: 'conflict', files: ['mod.txt'] }],
    });
    expect(read(f.repo, 'mod.txt')).not.toContain('<<<<<<<');
  });

  test('apply anyway writes the markers, names the files and lets the next one go', async () => {
    const f = fixture();
    const { first, second } = await conflicting(f);
    const index = indexBytes(f.repo);

    const done = await choose(f, 'apply-anyway');

    expect(done.entry).toMatchObject({
      state: 'applied',
      flags: ['conflicts'],
      repos: [{ files: ['mod.txt'] }],
    });
    expect(read(f.repo, 'mod.txt')).toContain('<<<<<<<');
    expect(read(f.repo, 'mine')).toBe('mine\n');
    expect(indexBytes(f.repo).equals(index)).toBe(true);
    expect(agent(f, 'one').status).toBe('test');
    f.handIn('two');
    await f.engine.advance();
    expect(entry(f, second).state).toBe('applied');
    expect(entry(f, first).state).toBe('applied');
  });

  test('cancel changes nothing and lets the next one go', async () => {
    const f = fixture();
    const { first, second } = await conflicting(f);
    const untouched = snapshot(f.repo);

    await choose(f, 'cancel');

    untouched();
    expect(entry(f, first).state).toBe('cancelled');
    expect(applyRefs(f.repo)).toEqual([]);
    expect(agent(f, 'one').status).toBe('apply');
    await f.engine.advance();
    expect(entry(f, second).state).toBe('applied');
  });

  test('the reply of a client chooses', async () => {
    const f = fixture();
    const { first } = await conflicting(f);
    const item = waiting(f).find((found) => found.agent === 'one')!;

    const outcome = carnetOf(f).supervisor.reply(
      SESSION,
      { item: item.id, text: 'keep both' },
      { forkUnavailable: null, permissions: [] },
    );

    expect(outcome.apply).toMatchObject({ id: first, choice: 'send-back', feedback: 'keep both' });
    const { effects } = await f.engine.resolve(SESSION, outcome.apply!);
    expect(effects).toMatchObject([
      { type: 'wake', message: expect.stringContaining('keep both') },
    ]);
  });

  test('of two choices sent at once the second is refused', async () => {
    const f = fixture();
    const { first } = await conflicting(f);

    const [one, two] = await Promise.allSettled([choose(f, 'send-back'), choose(f, 'cancel')]);

    expect(one.status).toBe('fulfilled');
    expect(two).toMatchObject({
      status: 'rejected',
      reason: { code: 'APPLY_STATE', message: expect.stringContaining('already being carried') },
    });
    expect(entry(f, first).state).toBe('sent-back');
    await expect(choose(f, 'apply-anyway')).rejects.toMatchObject({ code: 'APPLY_STATE' });
  });

  test('a retry is not offered', async () => {
    const f = fixture();
    await conflicting(f);

    await expect(choose(f, 'retry')).rejects.toMatchObject({ code: 'APPLY_STATE' });
  });
});

describe('after a failed check', () => {
  test('send back takes the changes out and hands the agent what failed', async () => {
    const f = fixture();
    const { one, first, second, clean } = await failing(f);

    const { effects } = await choose(f, 'send-back');

    clean();
    expect(entry(f, first).state).toBe('sent-back');
    expect(read(one, 'mod.txt')).toContain('line 30 USER');
    expect(effects).toMatchObject([{ message: expect.stringContaining('broken') }]);

    git(one, 'clean', '-q', '-f', '--', 'new-one');
    handsIn(f, 'one');
    f.handIn('two');
    await f.engine.advance();

    expect(entry(f, first).state).toBe('applied');
    expect(entry(f, second).state).toBe('applied');
    expect(read(f.repo, 'mod.txt')).toContain('line 3 ONE');
  });

  test('apply anyway keeps the changes and flags them', async () => {
    const f = fixture();
    const { second } = await failing(f);
    const written = files(f.repo);

    const done = await choose(f, 'apply-anyway');

    expect(files(f.repo)).toEqual(written);
    expect(done.entry).toMatchObject({ state: 'applied', flags: ['check-failed'] });
    expect(agent(f, 'one').status).toBe('test');
    f.check('true');
    f.handIn('two');
    await f.engine.advance();
    expect(entry(f, second).state).toBe('applied');
  });

  test('cancel takes the changes out and keeps what the user has', async () => {
    const f = fixture();
    const { first, second, clean } = await failing(f);

    await choose(f, 'cancel');

    clean();
    expect(entry(f, first).state).toBe('cancelled');
    expect(applyRefs(f.repo)).toEqual([]);
    f.handIn('two');
    await f.engine.advance();
    expect(entry(f, second).state).toBe('applied');
  });

  test('a revert that is refused says why and leaves it blocked', async () => {
    const f = fixture();
    const { first } = await failing(f);
    mark(f.repo, 'mod.txt', 3, 'SINCE');
    const untouched = snapshot(f.repo);

    for (const choice of ['cancel', 'send-back'] as const) {
      await expect(choose(f, choice)).rejects.toMatchObject({
        code: 'APPLY_STATE',
        message: expect.stringContaining('mod.txt'),
      });
    }

    untouched();
    expect(entry(f, first).state).toBe('blocked');
  });
});

test('a repo that refuses takes a retry', async () => {
  const f = fixture();
  put(f.agent('one'), 'added.log.txt', 'one\n');
  put(f.repo, 'added.log.txt', 'in the way\n');
  git(f.repo, 'config', 'core.sparseCheckout', 'true');
  expect(await f.apply('one')).toMatchObject({ blocked: [{ cause: 'target' }] });
  git(f.repo, 'config', 'core.sparseCheckout', 'false');
  put(f.repo, 'added.log.txt', 'one\n');

  const done = await choose(f, 'retry');

  expect(done.entry.state).toBe('queued');
});

describe('an agent that cannot resume', () => {
  test('leaves the conflict to a new agent in its space', async () => {
    const f = fixture();
    const { one, first } = await conflicting(f);
    carnetOf(f).agents.setHarnessRef(agent(f, 'one').id, '');

    const { effects } = await choose(f, 'send-back');

    const resolver = agent(f, 'apply-one');
    expect(effects).toMatchObject([{ type: 'launch', agent: resolver.id }]);
    expect(resolver).toMatchObject({ isolatedSpace: one, status: 'running' });
    expect(resolver.mission).toContain('git diff');
    expect(agent(f, 'one')).toMatchObject({ status: 'apply', blockedOn: 'apply-one' });
    expect(waiting(f).filter((item) => item.type === 'apply' && item.agent === 'one')).toEqual([]);

    put(one, 'mod.txt', read(f.repo, 'mod.txt').replace('line 3 USER', 'line 3 BOTH'));
    handsIn(f, 'apply-one');
    const after = await f.engine.advance();

    expect(after).toContainEqual({ type: 'close', agent: resolver.id });
    expect(entry(f, first).state).toBe('applied');
    expect(read(f.repo, 'mod.txt')).toContain('line 3 BOTH');
    expect(agent(f, 'apply-one').status).toBe('closed');
    expect(read(one, 'mod.txt')).toContain('line 3 BOTH');
  });

  test('is found out when its resume fails', async () => {
    const f = fixture();
    await conflicting(f);
    await choose(f, 'send-back');
    carnetOf(f).agents.moveStatus(agent(f, 'one').id, 'running', 'did not resume: gone');

    const effects = await f.engine.advance();

    expect(effects).toMatchObject([{ type: 'launch', agent: agent(f, 'apply-one').id }]);
  });

  test('is found out when it is marked down for it', async () => {
    const f = fixture();
    await conflicting(f);
    await choose(f, 'send-back');
    carnetOf(f).agents.moveStatus(agent(f, 'one').id, 'running', null);
    carnetOf(f).agents.markStopped(agent(f, 'one').id, {
      kind: 'down',
      cause: 'did not resume: gone',
    });

    const effects = await f.engine.advance();

    expect(effects).toMatchObject([{ type: 'launch', agent: agent(f, 'apply-one').id }]);
  });
});

test('a send back cut before the agent is told can be sent again', async () => {
  const f = fixture();
  const { first } = await conflicting(f);
  await choose(f, 'send-back');
  // As if the server had died once the entry was moved.
  carnetOf(f).agents.update(SESSION, 'one', { status: 'apply' });
  await f.engine.advance();

  expect(entry(f, first).state).toBe('sent-back');
  expect(waiting(f).find((item) => item.agent === 'one')).toMatchObject({
    options: [{ id: 'apply:send-back' }, { id: 'apply:cancel' }],
  });
  const { effects } = await choose(f, 'send-back');
  expect(effects).toMatchObject([{ type: 'wake' }]);
});

test('a held agent is neither queued nor applied anyway', async () => {
  const f = fixture();
  const { first } = await conflicting(f);
  const carnet = carnetOf(f);
  carnet.agents.start(SESSION, { name: 'look', kind: 'review', task: 'look', target: 'one' });
  const report = join(f.root, 'reports/look.md');
  mkdirSync(join(f.root, 'reports'), { recursive: true });
  writeFileSync(report, '## Findings\n\n- blocking: x\n');
  carnet.agents.finish(SESSION, 'look', { reportPath: report, hasQuestions: false });

  await expect(choose(f, 'apply-anyway')).rejects.toMatchObject({ code: 'TARGET_HELD' });
  expect(entry(f, first).state).toBe('blocked');
  await choose(f, 'cancel');
  await expect(f.queue('one')).rejects.toMatchObject({ code: 'TARGET_HELD' });
});

test('a copy takes no choice on a repo outside it', async () => {
  const f = fixture();
  const { one, first } = await conflicting(f);
  const untouched = snapshot(f.repo);
  const space = files(one);
  mkdirSync(f.env.RUCHER_HOME!, { recursive: true });
  writeFileSync(join(f.env.RUCHER_HOME!, 'copy.json'), '{}');

  for (const choice of ['send-back', 'apply-anyway', 'cancel'] as const) {
    await expect(choose(f, choice)).rejects.toMatchObject({ code: 'OUTSIDE_COPY' });
  }

  untouched();
  expect(files(one)).toEqual(space);
  expect(entry(f, first).state).toBe('blocked');
});

/** Past the second git stamps commits with, so two attempts never share their ids. */
const nextSecond = () => new Promise((resolve) => setTimeout(resolve, 1100));

const binary = (word: string) => Buffer.from(`\0\x01${word}\n`);

/** `one` blocked on a binary file both changed, and on one it deleted that the user changed. */
async function unmarkable(f: Fixture) {
  const one = f.agent('one');
  put(one, 'bin.dat', binary('agent'));
  rmSync(join(one, 'del.txt'));
  put(f.repo, 'bin.dat', binary('user'));
  mark(f.repo, 'del.txt', 3, 'USER');
  resumable(f, 'one');
  const [entry] = await f.queue('one');
  expect(await f.engine.run(entry!.id)).toMatchObject({ state: 'blocked' });
  return { one, first: entry!.id };
}

describe('a conflict no marker shows', () => {
  test('apply anyway names what it leaves out and keeps the worktree on commit', async () => {
    const f = fixture();
    const { one } = await unmarkable(f);
    const untouched = snapshot(f.repo);

    const done = await choose(f, 'apply-anyway');

    untouched();
    expect(done.entry.repos[0]!.unwritten).toEqual(['bin.dat', 'del.txt']);
    await f.engine.commit(SESSION, { byHand: true });
    expect(agent(f, 'one').status).toBe('test');
    expect(existsSync(join(one, 'bin.dat'))).toBe(true);
  });

  test('send back blocks a file that comes back as it was handed', async () => {
    const f = fixture();
    const { one, first } = await unmarkable(f);

    const { effects } = await choose(f, 'send-back');

    expect(effects).toMatchObject([{ message: expect.stringContaining('git show') }]);
    handsIn(f, 'one');
    await f.engine.advance();
    expect(entry(f, first)).toMatchObject({
      state: 'blocked',
      blocked: [{ cause: 'conflict', files: ['bin.dat', 'del.txt'] }],
    });

    await nextSecond();
    await choose(f, 'send-back');
    put(one, 'bin.dat', binary('both'));
    put(
      f.root,
      'reports/one.md',
      '## Done\n\n- x\n\n## Kept as is\n\n- del.txt\n\n## Commit message\n\nwork\n',
    );
    carnetOf(f).agents.finish(SESSION, 'one', {
      reportPath: join(f.root, 'reports/one.md'),
      hasQuestions: false,
    });
    carnetOf(f).agents.turnEnded(agent(f, 'one').id);
    await f.engine.advance();

    expect(entry(f, first).state).toBe('applied');
    expect(readFileSync(join(f.repo, 'bin.dat'))).toEqual(binary('both'));
    expect(git(f.repo, 'for-each-ref', 'refs/rucher/handed')).toBe('');
  });
});

test('markers handed back twice still block', async () => {
  const f = fixture();
  const { first } = await conflicting(f);
  for (let round = 1; round <= 2; round += 1) {
    await choose(f, 'send-back');
    await nextSecond();
    handsIn(f, 'one');
    await f.engine.advance();
    expect(entry(f, first).state).toBe('blocked');
  }
  expect(read(f.repo, 'mod.txt')).not.toContain('<<<<<<<');
});

test('apply anyway writes again what the checkout lost since the failed check', async () => {
  const f = fixture();
  await failing(f);
  git(f.repo, 'checkout', '-q', '--', 'other.txt');
  put(f.repo, 'mod.txt', read(f.repo, 'mod.txt').replace('line 3 ONE', 'line 3'));

  const done = await choose(f, 'apply-anyway');

  expect(done.entry).toMatchObject({ state: 'applied', flags: ['check-failed'] });
  expect(read(f.repo, 'mod.txt')).toContain('line 3 ONE');
  expect(read(f.repo, 'mod.txt')).toContain('line 30 USER');
});

test('a resolving agent is told why, also when asked again', async () => {
  const f = fixture();
  await failing(f);
  await f.engine.resolve(SESSION, { agent: 'one', choice: 'send-back', feedback: 'mind the gap' });
  carnetOf(f).agents.markStopped(agent(f, 'one').id, { kind: 'down', cause: 'gone' });
  const again = await choose(f, 'send-back');
  expect(again.effects).toMatchObject([{ message: expect.stringContaining('mind the gap') }]);
  carnetOf(f).agents.moveStatus(agent(f, 'one').id, 'running', 'did not resume: gone');

  await f.engine.advance();

  expect(agent(f, 'apply-one').mission).toContain('broken');
  expect(agent(f, 'apply-one').mission).toContain('mind the gap');
});

test('an agent that gives up its change lets the next one go', async () => {
  const f = fixture();
  const { first, second } = await conflicting(f);
  await choose(f, 'send-back');
  f.handIn('two');
  carnetOf(f).agents.finish(SESSION, 'one', {
    reportPath: join(f.root, 'reports/one.md'),
    hasQuestions: false,
    nothingToApply: true,
  });
  carnetOf(f).agents.turnEnded(agent(f, 'one').id);

  await f.engine.advance();

  expect(entry(f, first).state).toBe('cancelled');
  expect(entry(f, second).state).toBe('applied');
});

test('send back works out again a worktree that changed since', async () => {
  const f = fixture();
  const { one, first } = await conflicting(f);
  put(one, 'later.txt', 'since\n');

  await choose(f, 'send-back');

  expect(entry(f, first).state).toBe('sent-back');
  expect(read(one, 'mod.txt')).toContain('<<<<<<<');
  expect(read(one, 'later.txt')).toBe('since\n');
});

test('a send back one worktree refuses writes to none', async () => {
  const f = makeFixture(['api', 'web'], undefined, true);
  fixtures.push(f);
  const [, web] = f.repos;
  const one = f.agent('one', { also: [web!] });
  const other = join(f.root, 'worktrees', 'one-0');
  mark(one, 'mod.txt', 3, 'ONE');
  mark(other, 'mod.txt', 3, 'ONE');
  mark(f.repo, 'mod.txt', 3, 'USER');
  resumable(f, 'one');
  expect(await f.apply('one')).toMatchObject({ state: 'blocked' });
  const before = files(one);
  writeFileSync(
    git(other, 'rev-parse', '--path-format=absolute', '--git-path', 'index.lock').trim(),
    '',
  );

  await expect(choose(f, 'send-back')).rejects.toMatchObject({ code: 'APPLY_STATE' });

  expect(files(one)).toEqual(before);
});

test('a resolving agent left open by a stopped server is closed', async () => {
  const f = fixture();
  const { one, first } = await conflicting(f);
  carnetOf(f).agents.setHarnessRef(agent(f, 'one').id, '');
  await choose(f, 'send-back');
  put(one, 'mod.txt', read(f.repo, 'mod.txt').replace('line 3 USER', 'line 3 BOTH'));
  handsIn(f, 'apply-one');
  // As if the server had died once the apply was queued again.
  await f.engine.again(first);

  await f.newEngine().advance();

  expect(agent(f, 'apply-one').status).toBe('closed');
  expect(entry(f, first).state).toBe('applied');
});

test('an apply on its way waits on nobody', async () => {
  const f = fixture();
  for (const name of ['one', 'two']) {
    put(f.agent(name), `new-${name}`, '1\n');
    handsIn(f, name);
  }
  const listed = () => waiting(f).map((item) => item.agent);
  expect(listed()).toEqual(['one', 'two']);
  const [, second] = await f.queue('one', 'two');
  expect(entry(f, second!.id).waitsFor).toBe('one');
  expect(listed()).toEqual([]);
});

test('an apply queued behind a blocked one says which holds it', async () => {
  const f = fixture();
  const { second } = await conflicting(f);
  f.handIn('two');

  expect(entry(f, second).waitsFor).toBe('one');
  expect(waiting(f).find((item) => item.agent === 'two')).toMatchObject({
    type: 'apply',
    note: 'Waits for the apply of one',
  });
  expect(waiting(f).find((item) => item.agent === 'two')!.options[0]!.id).not.toBe('next:close');
});

const report = (kept: string) =>
  `## Done\n\n- x\n\n## Kept as is\n\n${kept}\n\n## Commit message\n\nwork\n`;

function handsInWith(f: Fixture, name: string, kept: string) {
  carnetOf(f).agents.update(SESSION, name, { status: 'running' });
  put(f.root, `reports/${name}.md`, report(kept));
  carnetOf(f).agents.finish(SESSION, name, {
    reportPath: join(f.root, `reports/${name}.md`),
    hasQuestions: false,
  });
  if (agent(f, name).pendingStatus) carnetOf(f).agents.turnEnded(agent(f, name).id);
}

test('a file left as handed stays named beside another conflict, up to the commit', async () => {
  const f = fixture();
  const one = f.agent('one');
  put(one, 'bin.dat', binary('agent'));
  mark(one, 'mod.txt', 3, 'ONE');
  put(f.repo, 'bin.dat', binary('user'));
  mark(f.repo, 'mod.txt', 3, 'USER');
  resumable(f, 'one');
  const [queued] = await f.queue('one');
  await f.engine.run(queued!.id);
  await choose(f, 'send-back');
  await nextSecond();
  handsIn(f, 'one');
  await f.engine.advance();
  expect(entry(f, queued!.id)).toMatchObject({
    blocked: [{ cause: 'conflict', files: ['mod.txt', 'bin.dat'] }],
  });

  const done = await choose(f, 'apply-anyway');

  expect(done.entry.repos[0]!.unwritten).toEqual(['bin.dat']);
  git(f.repo, 'commit', '-q', '-a', '-m', 'by hand');
  await f.engine.commit(SESSION, { byHand: true });
  expect(existsSync(one)).toBe(true);
  const [ref] = git(f.repo, 'for-each-ref', '--format=%(refname)', 'refs/rucher/handed')
    .trim()
    .split('\n');
  expect(git(f.repo, 'show', `${ref}:bin.dat`)).toBe(binary('agent').toString());
});

test('a resolving agent says which files it leaves as they are', async () => {
  const f = fixture();
  const { first } = await unmarkable(f);
  carnetOf(f).agents.setHarnessRef(agent(f, 'one').id, '');
  await choose(f, 'send-back');

  handsInWith(f, 'apply-one', '- `bin.dat`\n- del.txt');
  await f.engine.advance();

  expect(entry(f, first).state).toBe('applied');
});

test('a second resolving agent is told where the version is, and how to leave a file', async () => {
  const f = fixture();
  const { one, first } = await unmarkable(f);
  carnetOf(f).agents.setHarnessRef(agent(f, 'one').id, '');
  await choose(f, 'send-back');
  const version = git(f.repo, 'for-each-ref', '--format=%(refname)', 'refs/rucher/handed').trim();

  for (const user of [undefined, 'user again']) {
    await nextSecond();
    // The user's next version makes the untouched file a conflict anew.
    if (user) put(f.repo, 'bin.dat', binary(user));
    handsIn(f, 'apply-one');
    await f.engine.advance();
    expect(entry(f, first).state).toBe('blocked');
    await choose(f, 'send-back');

    const { mission } = agent(f, 'apply-one');
    expect(mission).toContain(`git show ${version}:bin.dat`);
    expect(mission).toContain(`git show ${version}:del.txt`);
    expect(mission).toContain('## Kept as is');
    expect(git(one, 'show', `${version}:bin.dat`)).toBe(binary('agent').toString());
  }
});

test('a listed path keeps only that file', async () => {
  const f = fixture();
  const one = f.agent('one');
  put(one, 'logo.png', binary('agent'));
  put(one, 'assets/logo.png', binary('agent'));
  put(f.repo, 'logo.png', binary('user'));
  put(f.repo, 'assets/logo.png', binary('user'));
  resumable(f, 'one');
  const [queued] = await f.queue('one');
  await f.engine.run(queued!.id);
  await choose(f, 'send-back');

  handsInWith(f, 'one', '- assets/logo.png');
  await f.engine.advance();

  expect(entry(f, queued!.id)).toMatchObject({
    state: 'blocked',
    blocked: [{ files: ['logo.png'] }],
  });
});
