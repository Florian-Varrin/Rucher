import { join } from 'node:path';
import { rmSync, writeFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { applyTries, keepTries } from '../src/apply-tries.ts';
import { applyChoices, offeredChoices } from '../src/index.ts';
import { jobEvents, jobsSnapshot } from '../src/job-events.ts';
import { endedContext } from '../src/main-context.ts';
import { sessionOwed } from '../src/orchestrator.ts';
import { pendingItems } from '../src/pending.ts';
import {
  files,
  git,
  type Fixture,
  makeFixture,
  mark,
  put,
  read,
  SESSION,
  status,
} from './apply-fixture.ts';
import { LONG } from '../../system/tests/patience.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 30_000 });

const fixtures: Fixture[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) f.dispose();
});

const carnetOf = (f: Fixture) => f.store.workspace('shop');
const agentOf = (f: Fixture, name = 'one') => carnetOf(f).agents.get(SESSION, name)!;
const entryOf = (f: Fixture, name = 'one') =>
  carnetOf(f).applies.ofAgent(agentOf(f, name).id).at(-1)!;
const waiting = (f: Fixture) => pendingItems(carnetOf(f), SESSION, []);
const item = (f: Fixture) => waiting(f).find((one) => one.agent === 'one');

// Two writes of one instant would not tell which came first.
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/** The work handed in again, in a turn that ends. */
async function handIn(f: Fixture) {
  await tick();
  carnetOf(f).agents.update(SESSION, 'one', { status: 'running' });
  const reportPath = join(f.root, 'reports', 'one.md');
  carnetOf(f).agents.finish(SESSION, 'one', { reportPath, hasQuestions: false });
  if (agentOf(f).pendingStatus) carnetOf(f).agents.turnEnded(agentOf(f).id);
}

/** `one` blocked: on a line the user changed, or by a failing check. */
async function blocked(cause: 'conflict' | 'check', job?: number) {
  const f = makeFixture(['api'], undefined, true);
  fixtures.push(f);
  const space = f.agent('one', job === undefined ? {} : { job });
  mark(space, 'mod.txt', 3, 'ONE');
  put(space, 'new-one', '1\n');
  mark(f.repo, 'mod.txt', cause === 'conflict' ? 3 : 30, 'USER');
  if (cause === 'check') f.check('false');
  carnetOf(f).agents.setHarnessRef(agentOf(f).id, 'ref-one');
  const clean = { files: files(f.repo), status: status(f.repo) };
  expect(await f.apply('one')).toMatchObject({ state: 'blocked', blocked: [{ cause }] });
  const untouched = () => {
    expect(files(f.repo)).toEqual(clean.files);
    expect(status(f.repo)).toBe(clean.status);
  };
  await tick();
  return { f, space, untouched };
}

test('a conflict goes back to its agent by itself, and waits for nobody', async () => {
  const { f, space, untouched } = await blocked('conflict');
  expect(item(f)).toBeUndefined();

  const effects = await f.engine.advance();

  expect(entryOf(f).state).toBe('sent-back');
  expect(effects).toMatchObject([{ type: 'wake' }]);
  expect(agentOf(f).status).toBe('running');
  expect(read(space, 'mod.txt')).toContain('<<<<<<<');
  untouched();
});

test('the hand-in of a resolution wakes nobody while the server takes it up', async () => {
  const { f } = await blocked('conflict');
  await f.engine.advance();
  await handIn(f);
  carnetOf(f).mainContext.enqueue(SESSION, endedContext(carnetOf(f), agentOf(f)));

  expect(entryOf(f).state).toBe('sent-back');
  expect(sessionOwed(carnetOf(f), SESSION)).toEqual([]);
});

test('after two send backs the item stays, with the reason and what was tried', async () => {
  const { f, untouched } = await blocked('conflict');

  for (let time = 0; time < 2; time += 1) {
    await f.engine.advance();
    expect(entryOf(f).state).toBe('sent-back');
    await handIn(f);
    await f.engine.advance();
    expect(entryOf(f).state).toBe('blocked');
    await tick();
  }

  expect(await f.engine.advance()).toEqual([]);
  expect(entryOf(f).state).toBe('blocked');
  expect(item(f)?.text).toContain('conflict markers');
  expect(item(f)?.text).toContain('twice: after a conflict, then a conflict');
  untouched();
});

test('it stays with a user who set triage to human', async () => {
  const { f } = await blocked('conflict');
  f.byHand();

  expect(await f.engine.advance()).toEqual([]);

  expect(entryOf(f).state).toBe('blocked');
  expect(item(f)?.type).toBe('apply');
});

test('a failed check goes back too, with its changes out of the checkout', async () => {
  const { f, untouched } = await blocked('check');

  await f.engine.advance();

  expect(entryOf(f).state).toBe('sent-back');
  untouched();
});

test('an agent set to work again takes its blocked apply back', async () => {
  const { f, untouched } = await blocked('check');
  f.byHand();
  carnetOf(f).agents.modify(SESSION, 'one', 'do it better');

  expect(applyChoices(entryOf(f), false, true)).toEqual([]);
  await expect(f.engine.resolve(SESSION, { agent: 'one', choice: 'apply-anyway' })).rejects.toThrow(
    'one works on it',
  );

  await f.engine.advance();
  expect(entryOf(f).state).toBe('sent-back');
  untouched();

  f.check('true');
  await handIn(f);
  await f.engine.advance();
  expect(entryOf(f).state).toBe('applied');
});

test('one set to work over a conflict is told of it, with the merge in its worktree', async () => {
  const { f, space, untouched } = await blocked('conflict');
  f.byHand();
  carnetOf(f).agents.modify(SESSION, 'one', 'rename it too');

  const effects = await f.engine.advance();

  expect(effects).toMatchObject([
    { type: 'wake', agent: agentOf(f).id, message: expect.stringContaining('conflict') },
  ]);
  expect(read(space, 'mod.txt')).toContain('<<<<<<<');
  expect(f.engine.owed()).toEqual(effects);
  untouched();
});

test('one set to work while its hand-in is taken up is not queued, and a send back is refused', async () => {
  const { f } = await blocked('conflict');
  await f.engine.advance();
  await handIn(f);
  const engine = f.engine as unknown as { reposOf: (...args: unknown[]) => Promise<string[]> };
  const repos = engine.reposOf.bind(engine);
  const spy = vi.spyOn(engine, 'reposOf').mockImplementationOnce(async (...args) => {
    await expect(f.engine.resolve(SESSION, { agent: 'one', choice: 'send-back' })).rejects.toThrow(
      'one works on it',
    );
    carnetOf(f).agents.modify(SESSION, 'one', 'rename it too');
    return repos(...args);
  });

  await f.engine.advance();

  expect(spy).toHaveBeenCalled();
  expect(agentOf(f).status).toBe('running');
  expect(entryOf(f).state).toBe('sent-back');

  await handIn(f);
  await f.engine.advance();
  expect(entryOf(f).state).not.toBe('sent-back');
});

test('one that handed in again before the server looked is tried again', async () => {
  const { f } = await blocked('check');
  f.check('true');
  carnetOf(f).agents.modify(SESSION, 'one', 'do it better');
  await handIn(f);

  await f.engine.advance();

  expect(entryOf(f).state).toBe('applied');
});

test('the failed check of a closed agent is taken back, the edits of the user stay', async () => {
  const { f } = await blocked('check');
  mark(f.repo, 'mod.txt', 20, 'LATER');
  carnetOf(f).agents.drop(SESSION, 'one', 'given up');

  await f.engine.advance();

  expect(entryOf(f).state).toBe('cancelled');
  expect(read(f.repo, 'mod.txt')).not.toContain('ONE');
  expect(read(f.repo, 'mod.txt')).toContain('line 20 LATER');
  expect(read(f.repo, 'mod.txt')).toContain('line 30 USER');
});

test('what was committed by hand is not taken back', async () => {
  const { f } = await blocked('check');
  git(f.repo, 'add', '-A');
  git(f.repo, 'commit', '-qm', 'by hand');
  carnetOf(f).agents.drop(SESSION, 'one', 'committed by hand');

  await f.engine.advance();

  expect(entryOf(f).state).toBe('blocked');
  expect(status(f.repo)).toBe('');
});

test('an apply its repo refused is tried again once the repo takes it', async () => {
  const f = makeFixture(['api'], undefined, true);
  fixtures.push(f);
  const space = f.agent('one');
  mark(space, 'mod.txt', 3, 'ONE');
  const merge = join(f.repo, '.git/MERGE_HEAD');
  writeFileSync(merge, git(f.repo, 'rev-parse', 'HEAD'));
  expect(await f.apply('one')).toMatchObject({
    state: 'blocked',
    blocked: [{ cause: 'target' }],
  });

  await f.engine.sweep();
  expect(entryOf(f).state).toBe('blocked');

  rmSync(merge);
  await f.engine.sweep();
  expect(entryOf(f).state).toBe('queued');
  await f.engine.advance();
  expect(entryOf(f).state).toBe('applied');
});

test('an agent set to work over a refusal is applied once it hands in', async () => {
  const f = makeFixture(['api'], undefined, true);
  fixtures.push(f);
  mark(f.agent('one'), 'mod.txt', 3, 'ONE');
  const merge = join(f.repo, '.git/MERGE_HEAD');
  writeFileSync(merge, git(f.repo, 'rev-parse', 'HEAD'));
  await f.apply('one');
  await tick();
  carnetOf(f).agents.modify(SESSION, 'one', 'more');

  await f.engine.advance();
  expect(entryOf(f).state).toBe('queued');

  rmSync(merge);
  await handIn(f);
  await f.engine.advance();
  expect(entryOf(f).state).toBe('applied');
});

test('a check cut by a stop is run again', async () => {
  const f = makeFixture(['api'], undefined, true);
  fixtures.push(f);
  const space = f.agent('one');
  mark(space, 'mod.txt', 3, 'ONE');
  f.check('sleep 20');
  const [queued] = await f.queue('one');
  const running = f.engine.run(queued!.id);
  await vi.waitFor(() => expect(read(f.repo, 'mod.txt')).toContain('ONE'), { timeout: 10_000 });
  await f.engine.stop();
  await running;
  expect(entryOf(f).state).toBe('blocked');

  f.check('true');
  const next = f.newEngine();
  await next.recover();
  expect(await next.advance()).toEqual([]);

  expect(entryOf(f).state).toBe('applied');
  expect(read(f.repo, 'mod.txt')).toContain('line 3 ONE');
});

test('a repo left locked is recovered', async () => {
  const f = makeFixture(['api'], undefined, true);
  fixtures.push(f);
  f.agent('one');
  const [queued] = await f.queue('one');
  const carnet = carnetOf(f);
  const repos = queued!.repos.map(({ repo }) => repo);
  carnet.applies.lock({ repos, operation: 'apply', applyId: queued!.id });
  carnet.applies.leave(repos);

  await f.engine.sweep();

  expect(carnet.applies.locks()).toEqual([]);
  expect(entryOf(f).state).toBe('queued');
});

test('the thread of its job says that an apply blocked and was sent back', async () => {
  const f = makeFixture(['api'], undefined, true);
  fixtures.push(f);
  const carnet = carnetOf(f);
  const { id: job } = carnet.jobs.open(SESSION, 'Cart');
  const space = f.agent('one', { job });
  mark(space, 'mod.txt', 3, 'ONE');
  mark(f.repo, 'mod.txt', 3, 'USER');
  carnet.agents.setHarnessRef(agentOf(f).id, 'ref-one');
  const look = () => jobsSnapshot(carnet, SESSION, [job], () => 0);
  const before = look();

  await f.apply('one');
  await tick();
  await f.engine.advance();

  expect(jobEvents(before, look()).map(({ text }) => text)).toContain(
    "one's apply blocked: a conflict · sent back to it",
  );
});

/** Commits what the blocked apply wrote, then goes on editing the same file. */
function commitThenEdit(f: Fixture) {
  git(f.repo, 'add', '-A');
  git(f.repo, 'commit', '-qm', 'by hand');
  mark(f.repo, 'mod.txt', 20, 'LATER');
  return { files: files(f.repo), status: status(f.repo) };
}

test.each<[string, (f: Fixture) => unknown]>([
  ['the send back', () => undefined],
  ['an agent set to work', (f) => carnetOf(f).agents.modify(SESSION, 'one', 'more')],
  ['a closed agent', (f) => carnetOf(f).agents.drop(SESSION, 'one', 'done')],
])('%s takes nothing back that was committed', async (_what, act) => {
  const { f } = await blocked('check');
  const kept = commitThenEdit(f);
  act(f);

  await f.engine.advance();

  expect(entryOf(f).state).toBe('blocked');
  expect(files(f.repo)).toEqual(kept.files);
  expect(status(f.repo)).toBe(kept.status);
  expect(applyTries(agentOf(f), entryOf(f).id).stuck).toContain('mod.txt');
});

test('a hand-in seen before its turn ended is still taken up', async () => {
  const { f } = await blocked('check');
  f.check('true');
  carnetOf(f).agents.modify(SESSION, 'one', 'more');
  await tick();
  const reportPath = join(f.root, 'reports', 'one.md');
  carnetOf(f).agents.finish(SESSION, 'one', { reportPath, hasQuestions: false });
  expect(agentOf(f).pendingStatus).not.toBeNull();

  await f.engine.advance();
  expect(entryOf(f).state).toBe('sent-back');
  carnetOf(f).agents.turnEnded(agentOf(f).id);
  await f.engine.advance();

  expect(entryOf(f).state).toBe('applied');
});

test('a hand-in that lands while its changes are taken back is taken up', async () => {
  const { f } = await blocked('check');
  f.check('true');
  carnetOf(f).agents.modify(SESSION, 'one', 'more');
  const go = join(f.root, 'go');
  f.wrapGit(
    `case " $* " in *" apply "*) while [ -d '${f.root}' ] && [ ! -e '${go}' ]; do sleep 0.05; done;; esac`,
  );
  const engine = f.newEngine();

  const passing = engine.advance();
  await vi.waitFor(() => expect(carnetOf(f).applies.locks()).not.toEqual([]), {
    ...LONG,
    interval: 10,
  });
  await handIn(f);
  writeFileSync(go, '');
  await passing;
  await engine.advance();

  expect(entryOf(f).state).toBe('applied');
});

test('talking an item over leaves the apply and its choices', async () => {
  const { f } = await blocked('check');
  f.byHand();
  const kept = files(f.repo);
  carnetOf(f).agents.update(SESSION, 'one', { status: 'discussing' });
  await f.engine.advance();
  carnetOf(f).agents.update(SESSION, 'one', { status: 'apply' });
  await f.engine.advance();

  expect(entryOf(f).state).toBe('blocked');
  expect(files(f.repo)).toEqual(kept);
  expect(item(f)?.options.map(({ id }) => id)).toContain('apply:apply-anyway');
});

/** An edit of the user on the agent's own line, which no take-back gets past. */
function inTheWay(f: Fixture) {
  const written = read(f.repo, 'mod.txt');
  put(f.repo, 'mod.txt', written.replace('line 3 ONE', 'line 3 MINE'));
  return () => put(f.repo, 'mod.txt', written);
}

test('a move that failed is forgotten once a choice goes through', async () => {
  const { f } = await blocked('check');
  const remove = inTheWay(f);
  await f.engine.advance();
  expect(item(f)?.text).toContain('Rucher could not move it on');

  remove();
  await f.engine.resolve(SESSION, { agent: 'one', choice: 'send-back' });
  expect(applyTries(agentOf(f), entryOf(f).id).stuck).toBeUndefined();
  await handIn(f);
  await f.engine.advance();
  await tick();
  await f.engine.advance();

  expect(entryOf(f).state).toBe('sent-back');
  expect(applyTries(agentOf(f), entryOf(f).id).sent).toHaveLength(2);
});

test('the sweep tries a failed move again, the item staying meanwhile', async () => {
  const { f } = await blocked('check');
  const remove = inTheWay(f);
  await f.engine.advance();

  await f.engine.sweep();
  expect(item(f)?.text).toContain('Rucher could not move it on');
  remove();
  await f.engine.advance();

  expect(entryOf(f).state).toBe('sent-back');
});

test('the sweep gives a failed move up', async () => {
  const { f } = await blocked('check');
  const remove = inTheWay(f);
  await f.engine.advance();
  for (let time = 0; time < 5; time += 1) {
    await f.engine.sweep();
    await f.engine.advance();
  }

  remove();
  await f.engine.sweep();
  await f.engine.advance();

  expect(entryOf(f).state).toBe('blocked');
});

test('the apply of a closed agent that cannot be taken back waits, with why', async () => {
  const { f } = await blocked('check');
  const remove = inTheWay(f);
  carnetOf(f).agents.drop(SESSION, 'one', 'given up');

  await f.engine.advance();

  const [waits] = waiting(f).filter((one) => one.type === 'apply');
  expect(waits?.text).toContain('Rucher could not move it on');
  expect(waits?.options.map(({ id }) => id)).toEqual(['apply:apply-anyway', 'apply:cancel']);

  remove();
  const outcome = carnetOf(f).supervisor.reply(
    SESSION,
    { item: waits!.id, option: 'apply:cancel' },
    { forkUnavailable: null, permissions: [] },
  );
  await f.engine.resolve(SESSION, outcome.apply!);
  expect(entryOf(f).state).toBe('cancelled');
});

test('a stuck apply whose agent is down or blocked offers its choices', async () => {
  const { f } = await blocked('check');
  f.byHand();
  carnetOf(f).agents.modify(SESSION, 'one', 'do it better');
  keepTries(carnetOf(f), agentOf(f).id, entryOf(f).id, { stuck: 'history holds some of it' });
  expect(offeredChoices(carnetOf(f), agentOf(f), entryOf(f))).toEqual([]);

  const all = ['send-back', 'apply-anyway', 'cancel'];
  carnetOf(f).agents.markStopped(agentOf(f).id, { kind: 'down', cause: 'gone' });
  expect(offeredChoices(carnetOf(f), agentOf(f), entryOf(f))).toEqual(all);

  carnetOf(f).agents.clearStop(agentOf(f).id);
  carnetOf(f).agents.update(SESSION, 'one', { status: 'blocked' });
  expect(offeredChoices(carnetOf(f), agentOf(f), entryOf(f))).toEqual(all);
});
