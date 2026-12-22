import { expect, test } from 'vite-plus/test';
import { type Client, type EventName, type Thread } from '@rucher/protocol';
import { createChat, threadKey } from '../src/chat/store.ts';
import { createDiscussions } from '../src/discussion/store.ts';
import { plannedLine } from '../src/triage/triage.ts';

function fakeClient(answers: Record<string, unknown> = {}) {
  const calls: { method: string; params: unknown }[] = [];
  const listeners = new Map<string, ((payload: unknown) => void)[]>();
  const client = {
    request(method: string, params: unknown) {
      calls.push({ method, params });
      return Promise.resolve(answers[method] ?? { messages: [] });
    },
    on(event: string, listener: (payload: unknown) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return () => {};
    },
    onClose() {},
    close() {},
    isClosed: false,
  } as unknown as Client;
  const emit = (event: EventName, payload: unknown) => {
    for (const listener of listeners.get(event) ?? []) listener(payload);
  };
  return { client, calls, emit };
}

const thread = (patch: Partial<Thread> = {}): Thread => ({
  id: 7,
  agent: 'plan',
  item: 'question',
  n: 2,
  total: 3,
  openedAt: '2026-01-01T00:00:00Z',
  proposal: null,
  ...patch,
});

test('a thread has its own conversation, apart from its agent', async () => {
  const { client, calls, emit } = fakeClient();
  const chat = createChat();
  chat.attach(client);
  const agent = { session: 's1', agent: 'plan' };
  const discussed = { ...agent, thread: 7 };
  expect(threadKey(discussed)).not.toBe(threadKey(agent));

  await chat.open(discussed);
  expect(calls.at(-1)).toEqual({
    method: 'chat.history',
    params: { session: 's1', thread: 7, limit: expect.any(Number) },
  });

  emit('chat.message', {
    session: 's1',
    agent: 'plan',
    thread: 7,
    messageId: 'a1',
    role: 'assistant',
    text: 'in the thread',
  });
  emit('chat.message', {
    session: 's1',
    agent: 'plan',
    messageId: 'a2',
    role: 'assistant',
    text: 'in its own conversation',
  });
  expect(chat.thread(discussed).items.map((item) => item.id)).toEqual(['a1']);
  expect(chat.thread(agent).items.map((item) => item.id)).toEqual(['a2']);

  await chat.send(discussed, { to: 'thread', id: 7 }, 'why?', { working: [] });
  expect(calls.at(-1)).toEqual({
    method: 'chat.send',
    params: {
      session: 's1',
      target: { to: 'thread', id: 7 },
      text: 'why?',
      messageId: expect.any(String),
    },
  });
  const from = { session: 's1', agent: 'plan', thread: 7, messageId: 'q1', text: 'why?' };
  emit('chat.queued', { ...from, at: '2026-01-01T00:00:00Z', state: 'queued' });
  expect(chat.thread(discussed).queued).toMatchObject([{ id: 'q1', text: 'why?' }]);
  expect(chat.thread(agent).queued).toEqual([]);
  emit('chat.message', { ...from, role: 'user' });
  expect(chat.thread(discussed).queued).toEqual([]);
  expect(chat.thread(discussed).items.at(-1)).toMatchObject({ role: 'user', text: 'why?' });
  expect(chat.thread(agent).items).toHaveLength(1);

  await chat.interrupt(discussed);
  expect(calls.at(-1)).toMatchObject({
    method: 'chat.interrupt',
    params: { target: { to: 'thread', id: 7 } },
  });
});

test('a thread opens, is found, and the server settles it', async () => {
  const { client, calls } = fakeClient({
    'discussion.open': { thread: thread() },
    'discussion.list': { threads: [thread()] },
  });
  const request = client.request.bind(client) as never;
  const discussions = createDiscussions({ request });

  expect((await discussions.open('s1', 'plan', 'question', 2)).id).toBe(7);
  expect(calls.at(-1)).toEqual({
    method: 'discussion.open',
    params: { session: 's1', agent: 'plan', item: 'question', n: 2 },
  });
  expect((await discussions.find('s1', 'plan', 7))?.n).toBe(2);
  expect(await discussions.find('s1', 'plan', 8)).toBeUndefined();

  await discussions.settle('s1', 7, 'accept');
  expect(calls.at(-1)).toEqual({
    method: 'discussion.settle',
    params: { session: 's1', thread: 7, settle: 'accept' },
  });
});

test('a settlement gives back the agents nobody launched, worded for the supervisor', async () => {
  const planned = [
    { name: 'fix-cart', kind: 'implement', n: [1, 2] },
    { name: 'fix-names', kind: 'research', n: [3] },
  ];
  const { client } = fakeClient({ 'discussion.settle': { planned } });
  const discussions = createDiscussions({ request: client.request.bind(client) as never });

  const result = await discussions.settle('s1', 7, 'accept');
  expect(plannedLine(result.planned)).toBe(
    'Not launched: ask the session to start fix-cart (implement, findings 1, 2); fix-names (research, finding 3).',
  );
});
