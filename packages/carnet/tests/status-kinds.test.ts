import { expect, test } from 'vite-plus/test';
import { renderSections } from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

function fixture() {
  const { carnet } = withSession();
  const start = (name: string, kind: 'research' | 'analyze' | 'implement' | 'review') =>
    carnet.agents.start(SESSION, { name, task: 't', kind });
  start('webhook', 'implement');
  start('auth', 'research');
  start('login', 'analyze');
  start('cache', 'analyze');
  start('billing', 'implement');
  start('sso', 'analyze');
  carnet.agents.start(SESSION, { name: 'webhook-rv', task: 't', kind: 'review', target: 'main' });
  carnet.agents.finish(SESSION, 'webhook', { reportPath: 'w.md', hasQuestions: false });
  carnet.agents.finish(SESSION, 'auth', { reportPath: 'a.md', hasQuestions: false });
  carnet.agents.finish(SESSION, 'login', { reportPath: 'l.md', hasQuestions: false });
  carnet.questions.add(SESSION, 'cache', [
    { text: 'Where?', recommendation: 'Redis' },
    { text: 'TTL?', recommendation: '5 min' },
  ]);
  carnet.agents.finish(SESSION, 'cache', { reportPath: 'c.md', hasQuestions: true });
  carnet.findings.replace(SESSION, 'webhook-rv', [
    { severity: 'suggestion', text: 'rename' },
    { severity: 'blocking', location: 'route.ts:12', text: 'no auth' },
  ]);
  carnet.agents.finish(SESSION, 'webhook-rv', { reportPath: 'r.md', hasQuestions: false });
  carnet.agents.promote(SESSION, 'sso', { kind: 'implement' });
  return { carnet, session: carnet.sessions.require(SESSION) };
}

test('each line shows the kind and, while it waits, the next action with its detail', () => {
  const { carnet, session } = fixture();
  expect(renderSections(carnet.status.view(session))).toBe(
    [
      'Main',
      '  idle',
      '',
      'Waiting on you',
      '  1. ❓ [an] cache       validate · 2 questions',
      '  2. 👀 [an] login       validate · plan',
      '  3. 👀 [rv] webhook-rv  triage · 2 findings (1 blocking) → main',
      '  4. 👀 [rs] auth        inject',
      '  5. 📥 [im] webhook     apply',
      '',
      'Running',
      '  ⏳ [im] billing',
      '  ⏳ [im] sso      promoted from analyze',
    ].join('\n'),
  );
});

test('the detail counts only what is still open', () => {
  const { carnet, session } = fixture();
  carnet.questions.answer(SESSION, 'cache', [{ n: 1, answer: 'Redis' }]);
  carnet.findings.decide(SESSION, 'webhook-rv', [{ n: 1, decision: 'fixed' }]);
  const actions = carnet.status.view(session).waiting.map((line) => line.action);
  expect(actions).toContain('validate · 1 question');
  expect(actions).toContain('triage · 1 finding → main');
});

test('human steps come after every handover, and queue_reorder still wins', () => {
  const { carnet, session } = fixture();
  carnet.agents.update(SESSION, 'webhook', { status: 'test' });
  carnet.agents.update(SESSION, 'billing', { status: 'test' });
  const names = () => carnet.status.view(session).waiting.map((line) => line.name);
  expect(names()).toEqual(['cache', 'login', 'webhook-rv', 'auth', 'webhook', 'billing']);
  expect(carnet.status.view(session).waiting.at(-1)?.action).toBe('test');
  carnet.agents.reorderQueue(SESSION, ['billing']);
  expect(names()[0]).toBe('billing');
});

test('the kind filter keeps only agents of that kind', () => {
  const { carnet, session } = fixture();
  const view = carnet.status.view(session, { kind: 'analyze' });
  expect(view.waiting.map((line) => line.name)).toEqual(['cache', 'login']);
  expect(view.running).toEqual([]);
  expect(
    carnet.status.view(session, { kind: 'implement' }).running.map((line) => line.name),
  ).toEqual(['billing', 'sso']);
});

test('the journal filters events by the kind of their agent', () => {
  const { carnet } = fixture();
  const agents = (kind?: 'research' | 'review') =>
    new Set(carnet.events.read(SESSION, 100, true, kind).map((event) => event.agent));
  expect(agents('research')).toEqual(new Set(['auth']));
  expect(agents('review')).toEqual(new Set(['webhook-rv']));
  expect(agents().size).toBe(7);
});
