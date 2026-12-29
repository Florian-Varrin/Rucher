import type { AgentView } from '@rucher/carnet';
import { expect, test } from 'vite-plus/test';
import { agentLogLines, attentionNotice, jobText } from '../src/index.ts';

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
  expect(agentLogLines([], [running])).toEqual([{ agent: 'ui-questions', text: 'is planning' }]);
  const asking = agent('ui-questions', {
    status: 'answer',
    action: 'answer',
    detail: { questions: 3 },
    reportPath: 'reports/q.md',
  });
  expect(agentLogLines([running], [asking])).toEqual([
    { agent: 'ui-questions', text: 'has 3 questions · report reports/q.md' },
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
  ).toEqual([{ agent: 'rv', text: 'found a blocking issue' }]);
  const impl = agent('impl');
  expect(agentLogLines([impl], [{ ...impl, status: 'blocked', blockedCause: 'no Redis' }])).toEqual(
    [{ agent: 'impl', text: 'is blocked: no Redis' }],
  );
  expect(
    agentLogLines([impl], [{ ...impl, status: 'apply', blocked: true, blockedOn: 'rv' }]),
  ).toEqual([{ agent: 'impl', text: 'is waiting for rv' }]);
  expect(agentLogLines([], [agent('fix', { kind: 'implement', promotedFrom: 'rv' })])).toEqual([
    { agent: 'fix', text: 'is working, promoted from rv' },
  ]);
});

test('a finished plan says so, and a job line keeps its last useful text', () => {
  const running = agent('p');
  expect(agentLogLines([running], [{ ...running, status: 'review', action: 'validate' }])).toEqual([
    { agent: 'p', text: 'finished the plan' },
  ]);
  const event = (text: string) => ({ agent: 'p', text });
  expect(jobText([event('is planning')])).toBe('p is planning');
  expect(jobText([event('has 2 questions · report r.md'), event('closed')])).toBe(
    'p has 2 questions',
  );
  expect(jobText([event('finished the plan'), event('report r.md')])).toBe('p finished the plan');
  expect(jobText([event('closed')])).toBe('p closed');
});

test('a notification names what the supervisor is called to', () => {
  expect(attentionNotice('waiting', 'ttl')).toEqual({
    title: 'Waiting on you',
    body: 'ttl',
  });
  expect(attentionNotice('permission', 'ttl · Bash').title).toBe('Permission requested');
});

test('an agent that goes down stops reading as at work', () => {
  const working = agent('solo', { kind: 'research', state: 'working' });
  const down = { ...working, state: 'down' as const, stopped: { cause: 'gone', since: 'now' } };
  const [line] = agentLogLines([working], [down]);
  expect(line!.text).toBe('is down');
  expect(jobText([{ agent: 'solo', text: 'is researching' }, line!])).toBe('solo is down');
});
