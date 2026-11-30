import { expect, test } from 'vite-plus/test';
import { renderSections } from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

function setup() {
  const { carnet } = withSession();
  const names = () =>
    carnet.status.view(carnet.sessions.require(SESSION)).waiting.map((line) => line.name);
  const finish = (name: string) =>
    carnet.agents.finish(SESSION, name, { reportPath: 'r.md', hasQuestions: false });
  return { carnet, names, finish };
}

test('inside a rank, the agent waiting longest comes first, whatever its launch time', () => {
  const { carnet, names, finish } = setup();
  carnet.agents.start(SESSION, { name: 'early', task: 't', kind: 'implement' });
  carnet.agents.start(SESSION, { name: 'late', task: 't', kind: 'implement' });
  finish('early');
  finish('late');
  expect(names()).toEqual(['early', 'late']);
  carnet.agents.update(SESSION, 'early', { status: 'running' });
  finish('early');
  expect(names()).toEqual(['late', 'early']);
});

test('a note-only update keeps the waiting age', () => {
  const { carnet, names, finish } = setup();
  carnet.agents.start(SESSION, { name: 'first', task: 't', kind: 'implement' });
  carnet.agents.start(SESSION, { name: 'second', task: 't', kind: 'implement' });
  finish('first');
  finish('second');
  carnet.agents.update(SESSION, 'first', { status: 'apply', note: 'rebased' });
  expect(names()).toEqual(['first', 'second']);
});

test('a pin outranks a test, shows in the pane, and ends when its agent changes status', () => {
  const { carnet, names, finish } = setup();
  carnet.agents.start(SESSION, { name: 'tested', task: 't', kind: 'implement' });
  carnet.agents.start(SESSION, { name: 'scout', task: 't', kind: 'research' });
  finish('tested');
  finish('scout');
  carnet.agents.update(SESSION, 'tested', { status: 'test' });
  expect(names()).toEqual(['tested', 'scout']);
  carnet.agents.reorderQueue(SESSION, ['scout']);
  expect(names()).toEqual(['scout', 'tested']);
  expect(renderSections(carnet.status.view(carnet.sessions.require(SESSION)))).toContain(
    '1.📌 👀 [rs] scout',
  );
  carnet.agents.update(SESSION, 'scout', { status: 'discussing' });
  expect(carnet.agents.get(SESSION, 'scout')?.queueOrder).toBeNull();
  expect(names()).toEqual(['tested', 'scout']);
});
