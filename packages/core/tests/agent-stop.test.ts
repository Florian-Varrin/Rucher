import { expect, test } from 'vite-plus/test';
import { pendingItems } from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

const STOP = { kind: 'down', cause: 'server restarted' } as const;

function setup() {
  const { carnet, root } = withSession();
  const agent = carnet.agents.start(SESSION, { name: 'cart', task: 't', kind: 'research' });
  const current = () => carnet.agents.require(SESSION, 'cart');
  const view = () => carnet.status.agent(current());
  const session = () => carnet.sessions.require(SESSION);
  return { carnet, root, agent, current, view, session };
}

test('a marked agent stays running, shows down with its cause, and nothing else moves', () => {
  const { carnet, agent, current, view, session } = setup();
  const before = { agent: current(), session: session(), events: carnet.events.read(SESSION) };
  expect(view()).toMatchObject({ status: 'running', state: 'working' });
  expect(view().stopped).toBeUndefined();

  carnet.agents.markStopped(agent.id, STOP);

  const { stopped, ...rest } = current();
  expect(stopped).toMatchObject(STOP);
  expect({ ...rest, stopped: null }).toEqual(before.agent);
  expect(session()).toEqual(before.session);
  expect(carnet.events.read(SESSION)).toEqual(before.events);
  expect(view()).toMatchObject({
    status: 'running',
    state: 'down',
    stopped: { cause: 'server restarted', since: stopped!.since },
  });
});

test('the first stop of a kind keeps its cause and date; another kind replaces it', () => {
  const { carnet, agent, current, view } = setup();
  const first = carnet.agents.markStopped(agent.id, STOP).stopped;
  carnet.agents.markStopped(agent.id, { kind: 'down', cause: 'machine shut down' });
  expect(current().stopped).toEqual(first);
  carnet.agents.markStopped(agent.id, { kind: 'paused', cause: 'machine too hot' });
  expect(view()).toMatchObject({ state: 'paused', stopped: { cause: 'machine too hot' } });
});

test('a down agent does not count as work of its session', () => {
  const { carnet, agent, session } = setup();
  carnet.sessions.attach(SESSION, { kind: 'server' });
  const activity = () => carnet.status.session(session()).activity;
  expect(activity()).toBe('running');
  carnet.agents.markStopped(agent.id, STOP);
  expect(activity()).toBe('idle');
});

test('only a running agent with no end pending is marked', () => {
  const { carnet, agent, current, view } = setup();
  carnet.agents.update(SESSION, 'cart', { status: 'answer' });
  carnet.agents.markStopped(agent.id, STOP);
  expect(current().stopped).toBeNull();
  expect(view()).toMatchObject({ state: 'waiting' });

  carnet.agents.update(SESSION, 'cart', { status: 'running' });
  carnet.agents.pairSubagent(SESSION, 'id-cart', ['cart']);
  carnet.agents.finish(SESSION, 'cart', { reportPath: '/r.md', hasQuestions: false });
  carnet.agents.markStopped(agent.id, STOP);
  expect(current().stopped).toBeNull();
});

test('the stop is cleared by a start, an end, another status and a close', () => {
  const { carnet, agent, current, view } = setup();
  const mark = () => expect(carnet.agents.markStopped(agent.id, STOP).stopped).not.toBeNull();
  const cleared = () => expect(current().stopped).toBeNull();

  mark();
  carnet.agents.clearStop(agent.id);
  cleared();

  mark();
  carnet.agents.moveStatus(agent.id, 'running', 'did not resume: no claude');
  expect(current().stopped).not.toBeNull();
  carnet.agents.moveStatus(agent.id, 'apply', null);
  cleared();

  carnet.agents.moveStatus(agent.id, 'running', null);
  mark();
  carnet.agents.update(SESSION, 'cart', { status: 'review' });
  cleared();

  carnet.agents.moveStatus(agent.id, 'running', null);
  mark();
  carnet.agents.finish(SESSION, 'cart', { reportPath: '/r.md', hasQuestions: false });
  cleared();

  carnet.agents.moveStatus(agent.id, 'running', null);
  mark();
  carnet.agents.drop(SESSION, 'cart');
  cleared();
  expect(view().state).toBeUndefined();
});

test('a subagent that runs again is no longer down', () => {
  const { carnet, agent, current } = setup();
  carnet.agents.pairSubagent(SESSION, 'id-cart', ['cart']);
  carnet.agents.markStopped(agent.id, STOP);
  expect(carnet.agents.pairSubagent(SESSION, 'id-cart')?.stopped).toBeNull();
  expect(current().stopped).toBeNull();

  carnet.agents.markStopped(agent.id, STOP);
  carnet.agents.confirmSubagent(SESSION, 'id-cart', ['cart']);
  expect(current().stopped).toBeNull();

  carnet.agents.markStopped(agent.id, STOP);
  expect(carnet.agents.pairSubagent(SESSION, 'id-new', ['cart'], 'fork')?.stopped).toBeNull();
  expect(current().stopped).toBeNull();
});

test('a stopped subagent seen again has its last write moved to now', () => {
  const { carnet, agent, current } = setup();
  carnet.agents.pairSubagent(SESSION, 'id-cart', ['cart']);
  carnet.db.prepare("UPDATE agents SET updated_at = '2020-01-01' WHERE id = ?").run(agent.id);
  carnet.agents.markStopped(agent.id, STOP);
  carnet.agents.confirmSubagent(SESSION, 'id-cart', ['cart']);
  expect(current().updatedAt > '2020-01-01').toBe(true);
});

test('a down agent has no entry waiting on the user', () => {
  const { carnet, agent, session } = setup();
  carnet.questions.add(SESSION, 'cart', [{ text: 'Keep it?', recommendation: 'Yes' }]);
  carnet.agents.markStopped(agent.id, STOP);
  expect(pendingItems(carnet, SESSION, [])).toEqual([]);
  expect(carnet.status.session(session())).toMatchObject({ waiting: [], waitingCount: 0 });
});
