import { expect, test } from 'vite-plus/test';
import { agentAction, renderSections } from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

function fixture() {
  const { carnet } = withSession();
  const start = (name: string, kind: 'research' | 'plan' | 'implement' | 'review') =>
    carnet.agents.start(SESSION, { name, task: 't', kind });
  start('webhook', 'implement');
  start('auth', 'research');
  start('login', 'plan');
  start('cache', 'plan');
  start('billing', 'implement');
  start('sso', 'plan');
  carnet.agents.start(SESSION, { name: 'webhook-qa', task: 't', kind: 'review', target: 'main' });
  carnet.agents.finish(SESSION, 'webhook', { reportPath: 'w.md', hasQuestions: false });
  carnet.agents.finish(SESSION, 'auth', { reportPath: 'a.md', hasQuestions: false });
  carnet.agents.finish(SESSION, 'login', { reportPath: 'l.md', hasQuestions: false });
  carnet.questions.add(SESSION, 'cache', [
    { text: 'Where?', recommendation: 'Redis' },
    { text: 'TTL?', recommendation: '5 min' },
  ]);
  carnet.agents.finish(SESSION, 'cache', { reportPath: 'c.md', hasQuestions: true });
  carnet.findings.replace(SESSION, 'webhook-qa', [
    { severity: 'suggestion', text: 'rename' },
    { severity: 'blocking', location: 'route.ts:12', text: 'no auth' },
  ]);
  carnet.agents.finish(SESSION, 'webhook-qa', { reportPath: 'r.md', hasQuestions: false });
  carnet.agents.promote(SESSION, 'sso', { kind: 'implement' });
  return { carnet, session: carnet.sessions.require(SESSION) };
}

test('each line shows the kind and, while it waits, the next action with its detail', () => {
  const { carnet, session } = fixture();
  expect(renderSections(carnet.status.session(session))).toBe(
    [
      'Main',
      '  idle',
      '',
      'Waiting on supervisor',
      '  1. ❓ [pl] cache       validate · 2 questions',
      '  2. 👀 [pl] login       validate · plan',
      '  3. 👀 [rv] webhook-qa  triage · 2 findings (1 blocking) → main',
      '  4. 📥 [im] webhook     apply',
      '  5. 👀 [rs] auth        inject',
      '',
      'No job',
      '  📥 [im] webhook     apply',
      '  👀 [rs] auth        inject',
      '  👀 [pl] login       validate · plan',
      '  ❓ [pl] cache       validate · 2 questions',
      '  ⏳ [im] billing',
      '  ⏳ [im] sso         promoted from plan',
      '  👀 [rv] webhook-qa  triage · 2 findings (1 blocking) → main',
    ].join('\n'),
  );
});

test('the detail counts only what is still open', () => {
  const { carnet, session } = fixture();
  carnet.questions.answer(SESSION, 'cache', [{ n: 1, answer: 'Redis' }]);
  carnet.findings.decide(SESSION, 'webhook-qa', [{ n: 1, decision: 'fixed' }]);
  const waiting = carnet.status.session(session).waiting;
  const byName = (name: string) => waiting.find((agent) => agent.name === name);
  expect(byName('cache')?.detail).toEqual({ questions: 1 });
  expect(byName('webhook-qa')?.detail).toEqual({
    findings: { pending: 1, blocking: 0, deferred: 0 },
  });
  expect(waiting.map(agentAction)).toContain('validate · 1 question');
  expect(waiting.map(agentAction)).toContain('triage · 1 finding → main');
});

test('applied agents on test come first, then questions and handovers, and a pin wins', () => {
  const { carnet, session } = fixture();
  carnet.agents.update(SESSION, 'webhook', { status: 'test' });
  carnet.agents.update(SESSION, 'billing', { status: 'test' });
  const names = () => carnet.status.session(session).waiting.map((line) => line.name);
  expect(names()).toEqual(['webhook', 'billing', 'cache', 'login', 'webhook-qa', 'auth']);
  carnet.agents.reorderQueue(SESSION, ['auth']);
  expect(names()[0]).toBe('auth');
});

test('the kind filter keeps only agents of that kind', () => {
  const { carnet, session } = fixture();
  const view = carnet.status.session(session, 'plan');
  expect(view.waiting.map((line) => line.name)).toEqual(['cache', 'login']);
  expect(view.running).toEqual([]);
  expect(carnet.status.session(session, 'implement').running.map((line) => line.name)).toEqual([
    'billing',
    'sso',
  ]);
});

test('the journal filters events by the kind of their agent', () => {
  const { carnet } = fixture();
  const agents = (kind?: 'research' | 'review') =>
    new Set(carnet.events.read(SESSION, 100, true, kind).map((event) => event.agent));
  expect(agents('research')).toEqual(new Set(['auth']));
  expect(agents('review')).toEqual(new Set(['webhook-qa']));
  expect(agents().size).toBe(7);
});
