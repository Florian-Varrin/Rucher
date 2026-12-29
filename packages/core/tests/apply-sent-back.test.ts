import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { offeredChoices } from '../src/index.ts';
import { pendingItems } from '../src/pending.ts';
import { makeFixture, mark, type Fixture, SESSION } from './apply-fixture.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 30_000 });

const fixtures: Fixture[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) f.dispose();
});

/** `one` sent back on a conflict, to itself or, with no conversation, to a resolver. */
async function sentBack(resumable = true) {
  const f = makeFixture(['api'], undefined, true);
  fixtures.push(f);
  const carnet = f.store.workspace('shop');
  const agent = (name = 'one') => carnet.agents.get(SESSION, name)!;
  mark(f.agent('one'), 'mod.txt', 3, 'ONE');
  mark(f.repo, 'mod.txt', 3, 'USER');
  if (resumable) carnet.agents.setHarnessRef(agent().id, 'ref-one');
  await f.apply('one');
  await f.engine.advance();
  const entry = () => carnet.applies.ofAgent(agent().id).at(-1)!;
  expect(entry().state).toBe('sent-back');
  const seen = () => ({
    choices: offeredChoices(carnet, agent(), entry()),
    listed: pendingItems(carnet, SESSION, [])
      .filter((item) => item.type === 'apply')
      .flatMap((item) => item.options.map(({ id }) => id)),
  });
  return { f, carnet, agent, seen };
}

const NOTHING = { choices: [], listed: [] };

test('an apply sent back asks nothing while its agent is on it', async () => {
  const { f, seen } = await sentBack();

  expect(seen()).toEqual(NOTHING);
  await expect(f.engine.resolve(SESSION, { agent: 'one', choice: 'cancel' })).rejects.toThrow(
    'one works on it',
  );
});

test('a stopped agent leaves the way out, until it runs again', async () => {
  const { carnet, agent, seen } = await sentBack();

  carnet.agents.markStopped(agent().id, { kind: 'down', cause: 'gone' });
  expect(seen().choices).toEqual(['send-back', 'cancel']);

  carnet.agents.clearStop(agent().id);
  expect(seen()).toEqual(NOTHING);
});

test('a paused agent leaves only the cancel, and the server takes no send back', async () => {
  const { f, carnet, agent, seen } = await sentBack();

  carnet.agents.markStopped(agent().id, { kind: 'paused', cause: 'board 83 °C' });

  expect(seen().choices).toEqual(['cancel']);
  await expect(f.engine.resolve(SESSION, { agent: 'one', choice: 'send-back' })).rejects.toThrow(
    'it takes cancel',
  );
});

test('an agent blocked by its environment leaves the way out', async () => {
  const { carnet, seen } = await sentBack();

  carnet.agents.update(SESSION, 'one', { status: 'blocked' });

  expect(seen().choices).toEqual(['send-back', 'cancel']);
});

test('a closed agent leaves only the cancel', async () => {
  const { carnet, seen } = await sentBack();

  carnet.agents.drop(SESSION, 'one', 'not wanted');

  expect(seen().choices).toEqual(['cancel']);
});

test('a hand-in asks nothing before the server has taken it up', async () => {
  const { f, carnet, agent, seen } = await sentBack();
  await new Promise((resolve) => setTimeout(resolve, 5));

  const reportPath = join(f.root, 'reports', 'one.md');
  carnet.agents.finish(SESSION, 'one', { reportPath, hasQuestions: false });
  if (agent().pendingStatus) carnet.agents.turnEnded(agent().id);

  expect(seen()).toEqual(NOTHING);
});

test('an agent resolving it in place of its own asks nothing until it stops', async () => {
  const { carnet, agent, seen } = await sentBack(false);

  expect(agent().status).toBe('apply');
  expect(seen()).toEqual(NOTHING);

  carnet.agents.markStopped(agent('apply-one').id, { kind: 'down', cause: 'gone' });

  expect(seen()).toEqual({ choices: ['send-back', 'cancel'], listed: [] });
});
