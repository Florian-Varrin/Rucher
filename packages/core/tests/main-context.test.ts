import { expect, test } from 'vite-plus/test';
import { SESSION, withSession } from './helpers.ts';

const OTHER = '7b1e0c3a-0000-4000-8000-000000000009';

test('main context lines queue in order, and a delivered line is never delivered again', () => {
  const { carnet } = withSession();
  const agent = carnet.agents.start(SESSION, { name: 'cache', task: 'Cache', kind: 'plan' });
  const launched = carnet.mainContext.enqueue(SESSION, {
    kind: 'agent.launched',
    agentId: agent.id,
    data: { name: 'cache', mode: 'cold' },
    actor: 'gui',
  });
  const ended = carnet.mainContext.enqueue(SESSION, { kind: 'agent.ended', agentId: agent.id });
  expect(launched).toMatchObject({
    session: SESSION,
    kind: 'agent.launched',
    agentId: agent.id,
    data: { name: 'cache', mode: 'cold' },
    actor: 'gui',
    deliveredAt: null,
    via: null,
  });
  expect(ended.data).toBeNull();
  expect(carnet.mainContext.pending(SESSION).map((item) => item.id)).toEqual([
    launched.id,
    ended.id,
  ]);

  const first = carnet.mainContext.deliver(SESSION, 'tool', [launched.id]);
  expect(first.map((item) => [item.id, item.via])).toEqual([[launched.id, 'tool']]);
  expect(first[0]!.deliveredAt).not.toBeNull();
  expect(carnet.mainContext.deliver(SESSION, 'message', [launched.id])).toEqual([]);

  const rest = carnet.mainContext.deliver(SESSION, 'message');
  expect(rest.map((item) => item.id)).toEqual([ended.id]);
  expect(carnet.mainContext.pending(SESSION)).toEqual([]);
  expect(carnet.mainContext.deliver(SESSION, 'compaction')).toEqual([]);
  expect(carnet.mainContext.list(SESSION, { delivered: true }).map((item) => item.via)).toEqual([
    'message',
    'tool',
  ]);
  expect(carnet.mainContext.list(SESSION, { limit: 1 }).map((item) => item.id)).toEqual([ended.id]);
});

test('a main context line refuses an unknown delivery, an empty kind or another session agent', () => {
  const { carnet } = withSession();
  carnet.sessions.ensure(OTHER);
  const elsewhere = carnet.agents.start(OTHER, { name: 'other', task: 'Other', kind: 'plan' });
  expect(() => carnet.mainContext.enqueue(SESSION, { kind: '' })).toThrow('kind');
  expect(() =>
    carnet.mainContext.enqueue(SESSION, { kind: 'agent.ended', agentId: elsewhere.id }),
  ).toThrow('No agent');
  // @ts-expect-error an unknown delivery
  expect(() => carnet.mainContext.deliver(SESSION, 'push')).toThrow('Unknown delivery');
});

test('decisions are journaled with their actor, answer and latency, and take a later human answer', () => {
  const { carnet } = withSession();
  const agent = carnet.agents.start(SESSION, { name: 'cache', task: 'Cache', kind: 'plan' });
  const rule = carnet.decisions.record(SESSION, {
    agentId: agent.id,
    usage: 'permission',
    level: 1,
    actor: 'rule',
    question: { tool: 'Edit', input: { file_path: '/w/a.ts' } },
    action: 'allow',
    latencyMs: 0,
  });
  expect(rule).toMatchObject({
    agentId: agent.id,
    usage: 'permission',
    level: 1,
    actor: 'rule',
    mode: 'on',
    question: { tool: 'Edit', input: { file_path: '/w/a.ts' } },
    answer: null,
    action: 'allow',
    humanAnswer: null,
    latencyMs: 0,
  });
  const human = carnet.decisions.record(SESSION, {
    usage: 'permission',
    level: 4,
    actor: 'human',
    question: { tool: 'Bash', input: { command: 'make' } },
    answer: { behavior: 'deny', message: 'no' },
    action: 'deny',
    latencyMs: 4200,
  });
  expect(human.agentId).toBeNull();
  expect(carnet.decisions.setHumanAnswer(rule.id, { behavior: 'allow' }).humanAnswer).toEqual({
    behavior: 'allow',
  });
  expect(carnet.decisions.list(SESSION).map((decision) => decision.id)).toEqual([
    human.id,
    rule.id,
  ]);
  expect(carnet.decisions.list(SESSION, { agentId: agent.id })).toHaveLength(1);
  expect(carnet.decisions.list(SESSION, { usage: 'launch' })).toEqual([]);
  expect(carnet.decisions.list(SESSION, { limit: 1 })).toHaveLength(1);
});

test('a decision refuses an unknown actor, level or mode', () => {
  const { carnet } = withSession();
  const base = { usage: 'permission', question: {}, action: 'allow' };
  // @ts-expect-error an unknown actor
  expect(() => carnet.decisions.record(SESSION, { ...base, level: 1, actor: 'main' })).toThrow(
    'actor',
  );
  expect(() => carnet.decisions.record(SESSION, { ...base, level: 7, actor: 'rule' })).toThrow(
    'level',
  );
  expect(() =>
    // @ts-expect-error an unknown mode
    carnet.decisions.record(SESSION, { ...base, level: 1, actor: 'rule', mode: 'dry' }),
  ).toThrow('mode');
  expect(() => carnet.decisions.setHumanAnswer(99, 'yes')).toThrow('No decision');
});

test('an agent keeps its harness conversation id', () => {
  const { carnet } = withSession();
  const agent = carnet.agents.start(SESSION, { name: 'cache', task: 'Cache', kind: 'plan' });
  expect(agent.harnessRef).toBeNull();
  expect(carnet.agents.setHarnessRef(agent.id, 'conversation-1').harnessRef).toBe('conversation-1');
  expect(carnet.agents.byId(agent.id)?.harnessRef).toBe('conversation-1');
  expect(() => carnet.agents.setHarnessRef(999, 'x')).toThrow('No agent');
});

test('a merged session brings its decisions and its main context queue', () => {
  const { carnet } = withSession();
  carnet.sessions.ensure(OTHER);
  carnet.decisions.record(OTHER, {
    usage: 'permission',
    level: 1,
    actor: 'rule',
    question: {},
    action: 'allow',
  });
  const line = carnet.mainContext.enqueue(OTHER, { kind: 'inject', data: { text: 'hi' } });
  carnet.sessions.merge(OTHER, SESSION);
  expect(carnet.decisions.list(SESSION)).toHaveLength(1);
  expect(carnet.mainContext.pending(SESSION).map((item) => item.id)).toEqual([line.id]);
  expect(carnet.mainContext.pending(OTHER)).toEqual([]);
});
