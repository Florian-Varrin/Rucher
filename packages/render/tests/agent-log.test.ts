import type { AgentView } from '@rucher/carnet';
import { expect, test } from 'vite-plus/test';
import { agentLogLines, attentionNotice } from '../src/index.ts';

function agent(name: string, fields: Partial<AgentView> = {}): AgentView {
  return {
    id: name.length,
    name,
    kind: 'plan',
    abbr: 'pl',
    status: 'running',
    gesture: '',
    action: '',
    detail: {},
    blockedOn: null,
    awaiting: null,
    blocked: false,
    blockedCause: null,
    note: null,
    pinned: false,
    later: null,
    laterAfter: null,
    recalled: false,
    promotedFrom: null,
    reportPath: null,
    sandbox: null,
    target: null,
    step: null,
    ...fields,
  } as AgentView;
}

test('an agent launched, finished with questions, then closed', () => {
  const running = agent('ui-questions');
  expect(agentLogLines([], [running])).toEqual([
    { agent: 'ui-questions', text: 'launched · plan' },
  ]);
  const asking = agent('ui-questions', {
    status: 'answer',
    action: 'answer',
    detail: { questions: 3 },
    reportPath: 'reports/q.md',
  });
  expect(agentLogLines([running], [asking])).toEqual([
    { agent: 'ui-questions', text: 'finished · 3 questions to answer · report reports/q.md' },
  ]);
  const answered = agent('ui-questions', { ...asking, detail: { questions: 2 } });
  expect(agentLogLines([asking], [answered])).toEqual([]);
  expect(agentLogLines([answered], [])).toEqual([{ agent: 'ui-questions', text: 'closed' }]);
});

test('blocked, waiting on another agent, findings posted and a promotion read as such', () => {
  const review = agent('rv', { kind: 'review', status: 'review', action: 'triage' });
  expect(
    agentLogLines(
      [review],
      [{ ...review, detail: { findings: { pending: 2, blocking: 1, deferred: 0 } } }],
    ),
  ).toEqual([{ agent: 'rv', text: '2 findings to triage' }]);
  const impl = agent('impl');
  expect(agentLogLines([impl], [{ ...impl, status: 'blocked', blockedCause: 'no Redis' }])).toEqual(
    [{ agent: 'impl', text: 'blocked: no Redis' }],
  );
  expect(
    agentLogLines([impl], [{ ...impl, status: 'apply', blocked: true, blockedOn: 'rv' }]),
  ).toEqual([{ agent: 'impl', text: '→ rv' }]);
  expect(agentLogLines([], [agent('fix', { kind: 'implement', promotedFrom: 'rv' })])).toEqual([
    { agent: 'fix', text: 'promoted from rv · implement' },
  ]);
});

test('a notification names what the supervisor is called to', () => {
  expect(attentionNotice('waiting', 'ttl')).toEqual({
    title: 'Waiting on supervisor',
    body: 'ttl',
  });
  expect(attentionNotice('permission', 'ttl · Bash').title).toBe('Permission requested');
});
