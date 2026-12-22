import { expect, test } from 'vite-plus/test';
import { renderSections, stepText } from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

function setup() {
  const { carnet } = withSession();
  const view = () => carnet.status.session(carnet.sessions.require(SESSION));
  const names = () => view().waiting.map((line) => line.name);
  const finish = (name: string) =>
    carnet.agents.finish(SESSION, name, { reportPath: 'r.md', hasQuestions: false });
  const start = (name: string, kind = 'implement') =>
    carnet.agents.start(SESSION, { name, task: 't', kind });
  return { carnet, view, names, finish, start };
}

test('a plain Later goes last, even behind a deferred review, and ends with the next status', () => {
  const { carnet, names, finish, start } = setup();
  for (const name of ['first', 'second', 'third']) start(name);
  for (const name of ['first', 'second', 'third']) finish(name);
  carnet.agents.step(SESSION, { name: 'first', step: 'later' });
  expect(names()).toEqual(['second', 'third', 'first']);
  expect(carnet.agents.get(SESSION, 'first')).toMatchObject({ later: 'plain', laterAfter: null });
  carnet.agents.update(SESSION, 'first', { status: 'test' });
  expect(carnet.agents.get(SESSION, 'first')?.later).toBeNull();
  expect(names()[0]).toBe('first');
});

test('a Later after an agent waits under blocked, then heads the queue once that agent hands in', () => {
  const { carnet, view, names, finish, start } = setup();
  for (const name of ['slow', 'asks', 'other']) start(name);
  finish('asks');
  finish('other');
  carnet.agents.step(SESSION, { name: 'asks', step: 'later_after', after: 'slow' });
  expect(names()).toEqual(['other']);
  expect(view().blocked.map((agent) => [agent.name, agent.blockedOn])).toEqual([['asks', 'slow']]);
  expect(renderSections(view())).toContain('→ slow');
  finish('slow');
  const asks = view().waiting.find((agent) => agent.name === 'asks');
  expect(asks).toMatchObject({ recalled: true, blocked: false, later: 'recalled' });
  expect(names()).toEqual(['asks', 'other', 'slow']);
});

test('a Later after an agent comes back when that agent is closed', () => {
  const { carnet, names, finish, start } = setup();
  for (const name of ['slow', 'asks', 'other']) start(name);
  finish('asks');
  finish('other');
  carnet.agents.step(SESSION, { name: 'asks', step: 'later_after', after: 'slow' });
  expect(names()).toEqual(['other']);
  carnet.agents.drop(SESSION, 'slow');
  expect(names()).toEqual(['asks', 'other']);
});

test('a Later after an agent that is blocked on another still waits', () => {
  const { carnet, names, finish, start } = setup();
  for (const name of ['slow', 'dep', 'asks']) start(name);
  finish('asks');
  carnet.agents.update(SESSION, 'slow', { status: 'blocked', blockedOn: 'dep' });
  carnet.agents.update(SESSION, 'slow', { status: 'running' });
  carnet.agents.step(SESSION, { name: 'asks', step: 'later_after', after: 'slow' });
  carnet.agents.update(SESSION, 'slow', { status: 'blocked', blockedOn: 'dep' });
  expect(names()).toEqual([]);
});

test('a pin keeps priority over a recalled item', () => {
  const { carnet, names, finish, start } = setup();
  for (const name of ['slow', 'asks', 'pinned']) start(name);
  finish('asks');
  finish('pinned');
  carnet.agents.step(SESSION, { name: 'asks', step: 'later_after', after: 'slow' });
  finish('slow');
  expect(names()[0]).toBe('asks');
  carnet.agents.reorderQueue(SESSION, ['pinned']);
  expect(names()).toEqual(['pinned', 'asks', 'slow']);
});

test('Later is refused on itself, on an agent that is not running or blocked, and on one not waiting', () => {
  const { carnet, finish, start } = setup();
  for (const name of ['one', 'two', 'gone']) start(name);
  finish('one');
  finish('two');
  expect(() => carnet.agents.later(SESSION, 'one', 'one')).toThrow(/itself/);
  expect(() => carnet.agents.later(SESSION, 'one', 'two')).toThrow(/not running or blocked/);
  expect(() => carnet.agents.later(SESSION, 'gone')).toThrow(/not waiting on the supervisor/);
  carnet.agents.drop(SESSION, 'gone');
  expect(() => carnet.agents.later(SESSION, 'gone')).toThrow();
  expect(() => carnet.agents.step(SESSION, { name: 'one', step: 'later_after' })).toThrow(
    /needs the agent/,
  );
});

test('the step text says what was put off', () => {
  const { carnet, finish, start } = setup();
  for (const name of ['slow', 'asks']) start(name);
  finish('asks');
  expect(stepText(carnet.agents.step(SESSION, { name: 'asks', step: 'later' }))).toContain(
    'end of the queue',
  );
  expect(
    stepText(carnet.agents.step(SESSION, { name: 'asks', step: 'later_after', after: 'slow' })),
  ).toContain('until slow hands in or closes');
});

test('the release is sticky: the agent waited on goes back to running, the item stays recalled', () => {
  const { carnet, view, names, finish, start } = setup();
  for (const name of ['slow', 'asks']) start(name);
  finish('asks');
  carnet.agents.step(SESSION, { name: 'asks', step: 'later_after', after: 'slow' });
  finish('slow');
  expect(carnet.agents.get(SESSION, 'asks')).toMatchObject({
    later: 'recalled',
    laterAfter: 'slow',
  });
  carnet.agents.update(SESSION, 'slow', { status: 'running' });
  const asks = view().waiting.find((agent) => agent.name === 'asks');
  expect(asks).toMatchObject({ recalled: true, blocked: false });
  expect(names()[0]).toBe('asks');
  carnet.agents.update(SESSION, 'asks', { status: 'test' });
  expect(carnet.agents.get(SESSION, 'asks')?.later).toBeNull();
});

test('a Later after a blocked agent is accepted', () => {
  const { carnet, view, finish, start } = setup();
  for (const name of ['slow', 'dep', 'asks']) start(name);
  finish('asks');
  carnet.agents.update(SESSION, 'slow', { status: 'blocked', blockedOn: 'dep' });
  carnet.agents.later(SESSION, 'asks', 'slow');
  expect(view().blocked.map((agent) => agent.name)).toContain('asks');
});

test('a promotion ends a Later', () => {
  const { carnet, finish, start } = setup();
  start('scout', 'research');
  finish('scout');
  carnet.agents.later(SESSION, 'scout');
  expect(carnet.agents.get(SESSION, 'scout')?.later).toBe('plain');
  carnet.agents.promote(SESSION, 'scout', { kind: 'plan' });
  expect(carnet.agents.get(SESSION, 'scout')).toMatchObject({ later: null, laterAfter: null });
});

test('a Later ends the pin of its item', () => {
  const { carnet, names, finish, start } = setup();
  for (const name of ['first', 'second']) start(name);
  for (const name of ['first', 'second']) finish(name);
  carnet.agents.reorderQueue(SESSION, ['first']);
  carnet.agents.later(SESSION, 'first');
  expect(carnet.agents.get(SESSION, 'first')?.queueOrder).toBeNull();
  expect(names()).toEqual(['second', 'first']);
});
