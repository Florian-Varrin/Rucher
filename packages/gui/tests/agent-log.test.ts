import { expect, test } from 'vite-plus/test';
import { agentLines, logAgents } from '../src/chat/agent-log.ts';
import { loadHistory, newThread, type Thread } from '../src/chat/thread.ts';
import type { AgentView, SessionView } from '../src/desk/status.ts';
import type { Snapshot } from '../src/desk/store.ts';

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
    actionText: null,
    runTag: null,
    ...fields,
  };
}

function session(agents: AgentView[], id = 's1'): SessionView {
  return { id, interface: 'rucher', agents } as unknown as SessionView;
}

function snapshot(at: string, sessions: SessionView[]): Snapshot {
  return {
    at,
    seq: 1,
    workspaces: [{ name: 'shop', sessions }],
    runners: [],
  } as unknown as Snapshot;
}

test('an agent launched, finished with questions, then closed', () => {
  const running = agent('ui-questions');
  expect(agentLines(session([]), session([running]))).toEqual([
    { agent: 'ui-questions', text: 'launched · plan' },
  ]);
  const asking = agent('ui-questions', {
    status: 'answer',
    action: 'answer',
    detail: { questions: 3 },
    reportPath: 'reports/q.md',
  });
  expect(agentLines(session([running]), session([asking]))).toEqual([
    { agent: 'ui-questions', text: 'finished · 3 questions to answer · report reports/q.md' },
  ]);
  const answered = agent('ui-questions', { ...asking, detail: { questions: 2 } });
  expect(agentLines(session([asking]), session([answered]))).toEqual([]);
  expect(agentLines(session([answered]), session([]))).toEqual([
    { agent: 'ui-questions', text: 'closed' },
  ]);
});

test('blocked, waiting on another agent, findings posted and a promotion read as such', () => {
  const review = agent('rv', { kind: 'review', status: 'review', action: 'triage' });
  expect(
    agentLines(
      session([review]),
      session([{ ...review, detail: { findings: { pending: 2, blocking: 1, deferred: 0 } } }]),
    ),
  ).toEqual([{ agent: 'rv', text: '2 findings to triage' }]);
  const impl = agent('impl');
  expect(
    agentLines(
      session([impl]),
      session([{ ...impl, status: 'blocked', blockedCause: 'no Redis' }]),
    ),
  ).toEqual([{ agent: 'impl', text: 'blocked: no Redis' }]);
  expect(
    agentLines(
      session([impl]),
      session([{ ...impl, status: 'apply', blocked: true, blockedOn: 'rv' }]),
    ),
  ).toEqual([{ agent: 'impl', text: '→ rv' }]);
  expect(
    agentLines(session([]), session([agent('fix', { kind: 'implement', promotedFrom: 'rv' })])),
  ).toEqual([{ agent: 'fix', text: 'promoted from rv · implement' }]);
});

test('the main thread logs from the second snapshot on, and history slots the lines by time', () => {
  const threads: Record<string, Thread> = {};
  const chat = {
    thread: ({ session: id }: { session: string }) => (threads[id] ??= newThread('messages')),
  };
  const first = snapshot('2026-12-20T10:00:00.000Z', [session([])]);
  logAgents(chat, null, first);
  expect(threads.s1).toBeUndefined();
  logAgents(chat, first, snapshot('2026-12-20T10:05:00.000Z', [session([agent('ui-smoke')])]));
  expect(threads.s1!.items).toMatchObject([
    { kind: 'agent', agent: 'ui-smoke', text: 'launched · plan' },
  ]);
  loadHistory(threads.s1!, {
    messages: [
      { id: 'h1', role: 'user', text: 'go', at: '2026-12-20T10:01:00.000Z', context: [] },
      { id: 'h2', role: 'assistant', text: 'started', at: '2026-12-20T10:06:00.000Z', context: [] },
    ],
  });
  expect(threads.s1!.items.map((item) => item.id)).toEqual(['h1', expect.any(String), 'h2']);
  expect(threads.s1!.items[1]).toMatchObject({ kind: 'agent' });
});
