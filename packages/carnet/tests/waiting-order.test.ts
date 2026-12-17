import { expect, test } from 'vite-plus/test';
import { agentAction, renderSections } from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

function setup() {
  const { carnet } = withSession();
  const names = () =>
    carnet.status.session(carnet.sessions.require(SESSION)).waiting.map((line) => line.name);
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
  expect(renderSections(carnet.status.session(carnet.sessions.require(SESSION)))).toContain(
    '1.📌 👀 [rs] scout',
  );
  carnet.agents.update(SESSION, 'scout', { status: 'discussing' });
  expect(carnet.agents.get(SESSION, 'scout')?.queueOrder).toBeNull();
  expect(names()).toEqual(['tested', 'scout']);
});

test('a review with only deferred findings waits after the rest, unless pinned', () => {
  const { carnet, names, finish } = setup();
  carnet.agents.start(SESSION, { name: 'main-check', task: 't', kind: 'review', target: 'main' });
  carnet.agents.start(SESSION, { name: 'scout', task: 't', kind: 'research' });
  finish('main-check');
  carnet.findings.replace(SESSION, 'main-check', [
    { severity: 'blocking', text: 'a' },
    { severity: 'to_fix', text: 'b' },
  ]);
  finish('scout');
  carnet.agents.update(SESSION, 'scout', { status: 'discussing' });
  expect(names()).toEqual(['main-check', 'scout']);
  carnet.findings.decide(SESSION, 'main-check', [
    { n: 1, decision: 'deferred' },
    { n: 2, decision: 'deferred' },
  ]);
  expect(names()).toEqual(['scout', 'main-check']);
  const checked = () =>
    carnet.status
      .session(carnet.sessions.require(SESSION))
      .waiting.find((agent) => agent.name === 'main-check');
  expect(checked()).toMatchObject({
    action: 'triage',
    target: 'main',
    detail: { findings: { pending: 2, blocking: 1, deferred: 2 } },
  });
  expect(agentAction(checked()!)).toBe('triage · 2 deferred (1 blocking) → main');
  carnet.agents.reorderQueue(SESSION, ['main-check']);
  expect(names()).toEqual(['main-check', 'scout']);
});

test('a review with a deferred finding and an undecided one keeps its triage rank', () => {
  const { carnet, names, finish } = setup();
  carnet.agents.start(SESSION, { name: 'main-check', task: 't', kind: 'review', target: 'main' });
  carnet.agents.start(SESSION, { name: 'scout', task: 't', kind: 'research' });
  finish('main-check');
  carnet.findings.replace(SESSION, 'main-check', [
    { severity: 'blocking', text: 'a' },
    { severity: 'to_fix', text: 'b' },
  ]);
  finish('scout');
  carnet.agents.update(SESSION, 'scout', { status: 'discussing' });
  carnet.findings.decide(SESSION, 'main-check', [{ n: 2, decision: 'deferred' }]);
  expect(names()).toEqual(['main-check', 'scout']);
});
