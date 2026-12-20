import { expect, test } from 'vite-plus/test';
import { agentAction, renderSections, stepAgent } from '../src/index.ts';
import { nextSteps, nextThen } from '../src/next-steps.ts';
import { SESSION, withSession } from './helpers.ts';

function fixture() {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'theme-vue', task: 't', kind: 'implement' });
  carnet.agents.start(SESSION, { name: 'theme-pass', task: 't', kind: 'plan' });
  carnet.agents.finish(SESSION, 'theme-pass', { reportPath: 'p.md', hasQuestions: false });
  const view = () => carnet.status.session(carnet.sessions.require(SESSION));
  return { carnet, view };
}

test('an agent waiting on another open agent leaves Waiting on supervisor for Waiting on agents', () => {
  const { carnet, view } = fixture();
  carnet.agents.update(SESSION, 'theme-pass', { status: 'discussing', blockedOn: 'theme-vue' });
  expect(renderSections(view())).toBe(
    [
      'Main',
      '  idle',
      '',
      'Waiting on supervisor',
      '  nothing',
      '',
      'Waiting on agents',
      '  💬 [pl] theme-pass  → theme-vue',
      '',
      'Running',
      '  ⏳ [im] theme-vue',
    ].join('\n'),
  );
});

test('it stays blocked while the blocker waits on the human, and comes back once the blocker closes', () => {
  const { carnet, view } = fixture();
  carnet.agents.update(SESSION, 'theme-pass', { status: 'review', blockedOn: 'theme-vue' });
  carnet.agents.finish(SESSION, 'theme-vue', { reportPath: 'v.md', hasQuestions: false });
  expect(view().waiting.map((line) => line.name)).toEqual(['theme-vue']);
  expect(view().blocked.map((line) => line.name)).toEqual(['theme-pass']);
  stepAgent(carnet, SESSION, { name: 'theme-vue', step: 'committed', commit: 'abc' });
  expect(view().blocked).toEqual([]);
  expect(view().waiting.map((line) => [line.name, agentAction(line)])).toEqual([
    ['theme-pass', 'validate · plan'],
  ]);
});

test('a blocker must be another open agent, without a cycle', () => {
  const { carnet } = fixture();
  carnet.agents.start(SESSION, { name: 'c', task: 't', kind: 'plan' });
  const block = (name: string, blockedOn: string) =>
    carnet.agents.update(SESSION, name, { status: 'discussing', blockedOn });
  expect(() => block('theme-pass', 'theme-pass')).toThrow(/itself/);
  expect(() => block('theme-pass', 'nobody')).toThrow(/not an open agent/);
  block('theme-pass', 'theme-vue');
  expect(() => block('theme-vue', 'theme-pass')).toThrow(/already waits on/);
  block('c', 'theme-pass');
  expect(() => block('theme-vue', 'c')).toThrow(/already waits on/);
  carnet.agents.drop(SESSION, 'c');
  expect(() => block('theme-pass', 'c')).toThrow(/not an open agent/);
});

test('null, a step, a close and a promotion clear the blocker', () => {
  const { carnet } = fixture();
  const blocked = () => carnet.agents.get(SESSION, 'theme-pass')?.blockedOn;
  const block = () =>
    carnet.agents.update(SESSION, 'theme-pass', { status: 'review', blockedOn: 'theme-vue' });
  block();
  carnet.agents.update(SESSION, 'theme-pass', { status: 'review' });
  expect(blocked()).toBe('theme-vue');
  carnet.agents.update(SESSION, 'theme-pass', { status: 'review', blockedOn: null });
  expect(blocked()).toBeNull();
  block();
  stepAgent(carnet, SESSION, { name: 'theme-pass', step: 'answered' });
  expect(blocked()).toBeNull();
  block();
  carnet.agents.promote(SESSION, 'theme-pass', { kind: 'implement' });
  expect(blocked()).toBeNull();
  carnet.agents.update(SESSION, 'theme-pass', { status: 'review', blockedOn: 'theme-vue' });
  carnet.agents.drop(SESSION, 'theme-pass');
  expect(carnet.agents.get(SESSION, 'theme-pass')?.blockedOn).toBeNull();
});

test('a running agent with a blocker shows under Waiting on agents, not Running, until the blocker closes', () => {
  const { carnet, view } = fixture();
  carnet.agents.start(SESSION, { name: 'later', task: 't', kind: 'plan' });
  carnet.agents.update(SESSION, 'later', { status: 'running', blockedOn: 'theme-vue' });
  expect(view().blocked.map((line) => line.name)).toEqual(['later']);
  expect(view().running.map((line) => line.name)).toEqual(['theme-vue']);
  carnet.agents.finish(SESSION, 'theme-vue', { reportPath: 'v.md', hasQuestions: false });
  stepAgent(carnet, SESSION, { name: 'theme-vue', step: 'committed', commit: 'abc' });
  expect(view().blocked).toEqual([]);
  expect(view().running.map((line) => line.name)).toEqual(['later']);
});

test('an agent to apply waits on its open review, and comes back once the review closes', () => {
  const { carnet, view } = fixture();
  carnet.agents.finish(SESSION, 'theme-vue', { reportPath: 'v.md', hasQuestions: false });
  carnet.agents.start(SESSION, {
    name: 'theme-check',
    task: 't',
    kind: 'review',
    target: 'theme-vue',
  });
  expect(view().waiting.map((line) => line.name)).toEqual(['theme-pass']);
  expect(view().blocked.map((line) => [line.name, agentAction(line)])).toEqual([
    ['theme-vue', '→ theme-check'],
  ]);
  carnet.agents.finish(SESSION, 'theme-check', { reportPath: 'c.md', hasQuestions: false });
  expect(view().waiting.map((line) => line.name)).toEqual(['theme-pass', 'theme-check']);
  expect(view().blocked.map((line) => line.name)).toEqual(['theme-vue']);
  carnet.agents.close(SESSION, 'theme-check', { type: 'triaged' });
  expect(view().blocked).toEqual([]);
  expect(view().waiting.map((line) => [line.name, agentAction(line)])).toContainEqual([
    'theme-vue',
    'apply',
  ]);
});

test('a stale blocked_on does not hide the open review', () => {
  const { carnet, view } = fixture();
  carnet.agents.finish(SESSION, 'theme-vue', { reportPath: 'v.md', hasQuestions: false });
  carnet.agents.start(SESSION, { name: 'theme-gone', task: 't', kind: 'plan' });
  carnet.agents.update(SESSION, 'theme-vue', { status: 'apply', blockedOn: 'theme-gone' });
  carnet.agents.close(SESSION, 'theme-gone', { type: 'injected' });
  carnet.agents.start(SESSION, {
    name: 'theme-check',
    task: 't',
    kind: 'review',
    target: 'theme-vue',
  });
  const held = view().blocked.find((line) => line.name === 'theme-vue');
  expect(held).toMatchObject({ blockedOn: 'theme-check', awaiting: 'theme-check' });
  expect(nextSteps(carnet, SESSION, carnet.agents.require(SESSION, 'theme-vue'))).toContain(
    'Waiting on its review theme-check',
  );
  expect(nextThen(carnet, SESSION, carnet.agents.require(SESSION, 'theme-vue'))).toEqual([]);
});

test('a review blocked by its environment still holds its target', () => {
  const { carnet, view } = fixture();
  carnet.agents.finish(SESSION, 'theme-vue', { reportPath: 'v.md', hasQuestions: false });
  carnet.agents.start(SESSION, {
    name: 'theme-check',
    task: 't',
    kind: 'review',
    target: 'theme-vue',
  });
  carnet.agents.update(SESSION, 'theme-check', { status: 'blocked' });
  expect(view().blocked.map((line) => [line.name, agentAction(line)])).toContainEqual([
    'theme-vue',
    '→ theme-check',
  ]);
});

test('after a loop send-back, the target on apply stays free until the reviewer resumes', () => {
  const { carnet, view } = fixture();
  carnet.agents.finish(SESSION, 'theme-vue', { reportPath: 'v.md', hasQuestions: false });
  carnet.agents.start(SESSION, {
    name: 'theme-check',
    task: 't',
    kind: 'review',
    target: 'theme-vue',
  });
  carnet.agents.update(SESSION, 'theme-check', { status: 'review', blockedOn: 'theme-vue' });
  expect(view().waiting.map((line) => line.name)).toContain('theme-vue');
  expect(view().blocked.map((line) => line.name)).toEqual(['theme-check']);
  carnet.agents.update(SESSION, 'theme-check', { status: 'running', blockedOn: null });
  expect(view().blocked.map((line) => [line.name, agentAction(line)])).toContainEqual([
    'theme-vue',
    '→ theme-check',
  ]);
});

test('a review whose open findings are all deferred does not hold its target', () => {
  const { carnet, view } = fixture();
  carnet.agents.finish(SESSION, 'theme-vue', { reportPath: 'v.md', hasQuestions: false });
  carnet.agents.start(SESSION, {
    name: 'theme-check',
    task: 't',
    kind: 'review',
    target: 'theme-vue',
  });
  carnet.findings.replace(SESSION, 'theme-check', [{ severity: 'suggestion', text: 'x' }]);
  carnet.agents.finish(SESSION, 'theme-check', { reportPath: 'c.md', hasQuestions: false });
  expect(view().blocked.map((line) => line.name)).toEqual(['theme-vue']);
  carnet.findings.decide(SESSION, 'theme-check', [{ n: 1, decision: 'deferred' }]);
  expect(view().blocked).toEqual([]);
  expect(view().waiting.map((line) => line.name)).toContain('theme-vue');
});
