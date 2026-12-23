import { expect, test } from 'vite-plus/test';
import { type Client, type EventName } from '@rucher/protocol';
import { createChat, threadKey } from '../src/chat/store.ts';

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
