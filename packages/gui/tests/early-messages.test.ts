import { afterEach, expect, test, vi } from 'vite-plus/test';
import type { Client } from '@rucher/protocol';
import { memoryStore } from '../src/chat/drafts.ts';
import { createChat } from '../src/chat/store.ts';
import { queueOf, visibleItems } from '../src/chat/thread.ts';

const main = { session: 's', agent: null };
const image = { mediaType: 'image/png' as const, data: 'QUJD' };

interface Request {
  method: string;
  params: { messageId: string; text: string };
  resolve: (result: object) => void;
  reject: (error: Error) => void;
}

// A server that answers only when the test says so; the history answers at once.
function world(store = memoryStore()) {
  const chat = createChat(undefined, store);
  const requests: Request[] = [];
  const page = { messages: [] as object[], queued: [] as object[] };
  function connect() {
    const listeners = new Map<string, (payload: unknown) => void>();
    const client = {
      isClosed: false,
      on: (event: string, listener: (payload: unknown) => void) => listeners.set(event, listener),
      request(method: string, params: Request['params']) {
        if (client.isClosed) return Promise.reject(new Error('Connection closed'));
        if (method === 'chat.history') return Promise.resolve(structuredClone(page));
        return new Promise<object>((resolve, reject) => {
          requests.push({ method, params, resolve, reject });
        });
      },
    };
    chat.attach(client as unknown as Client);
    return {
      emit: (event: string, payload: object) => listeners.get(event)!({ session: 's', ...payload }),
      cut() {
        client.isClosed = true;
        for (const request of requests) request.reject(new Error('Connection closed'));
      },
    };
  }
  const shown = (target: { session: string; agent: string | null } = main) =>
    visibleItems(chat.thread(target)).flatMap((item) =>
      item.kind === 'message' ? [[item.text, item.words ?? '']] : [],
    );
  const queue = () => queueOf(chat.thread(main)).map((row) => [row.text, row.words ?? '']);
  const send = (text: string, busy = false, images = [] as (typeof image)[]) =>
    chat.send(main, { to: 'main' }, text, { working: [], busy: () => busy }, images);
  const queued = (id: string, text: string) => ({ messageId: id, text, at: '', state: 'queued' });
  return { chat, connect, requests, page, shown, queue, send, queued };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

afterEach(() => vi.useRealTimers());

test('a message shows at once as sending, and once when the server tells of it', async () => {
  const { connect, requests, shown, send } = world();
  const server = connect();
  const sending = send('hello');
  expect(shown()).toEqual([['hello', 'Sending…']]);
  const { messageId } = requests[0]!.params;
  server.emit('chat.message', { messageId, role: 'user', text: 'hello' });
  expect(shown()).toEqual([['hello', '']]);
  requests[0]!.resolve({ state: 'sent' });
  await sending;
  expect(shown()).toEqual([['hello', '']]);
});

test('during a turn it waits in the queue, where nothing can be done to it yet', async () => {
  const { chat, connect, requests, shown, queue, send, queued } = world();
  const server = connect();
  const sending = send('hello', true);
  expect(shown()).toEqual([]);
  expect(queueOf(chat.thread(main))).toMatchObject([{ text: 'hello', unsent: true }]);
  requests[0]!.resolve({ state: 'queued' });
  await sending;
  expect(queue()).toEqual([['hello', '']]);
  server.emit('chat.queued', queued(requests[0]!.params.messageId, 'hello'));
  expect(queue()).toEqual([['hello', '']]);
  expect(queueOf(chat.thread(main))[0]!.unsent).toBeUndefined();
});

test('the server places it in the thread when no turn took it', async () => {
  const { connect, requests, shown, queue, send } = world();
  connect();
  const sending = send('hello', true);
  requests[0]!.resolve({ state: 'sent' });
  await sending;
  expect([shown(), queue()]).toEqual([[['hello', '']], []]);
});

test('a refused message leaves the thread', async () => {
  const { connect, requests, shown, send } = world();
  connect();
  const sending = send('hello');
  requests[0]!.reject(new Error('busy'));
  expect(await sending).toBe(true);
  expect(shown()).toEqual([]);
});

test('a cut connection says it is being checked, and the history gives one copy', async () => {
  const { chat, connect, requests, page, shown, send } = world();
  const server = connect();
  await chat.open(main);
  const sending = send('hello', false, [image]);
  server.cut();
  await settle();
  expect(shown()).toEqual([['hello', 'Checking…']]);
  const id = requests[0]!.params.messageId;
  page.messages = [{ id, role: 'user', text: 'hello', at: null, context: [] }];
  connect();
  expect(await sending).toBe(false);
  await settle();
  expect(shown()).toEqual([['hello', '']]);
  expect(requests).toHaveLength(1);
});

test('a message on its way at a reload comes back as a draft, images included', async () => {
  vi.useFakeTimers();
  const store = memoryStore();
  const before = world(store);
  before.connect();
  void before.send('hello', false, [image]);
  await settle();
  const after = world(store);
  after.connect();
  await vi.advanceTimersByTimeAsync(5000);
  await after.chat.drafts.open('s');
  expect(after.chat.drafts.stacks.s).toMatchObject([{ text: 'hello', images: [{ data: 'QUJD' }] }]);
  expect(await after.chat.drafts.flights()).toEqual([]);
  expect(after.requests).toEqual([]);
});

test('one the history holds after a reload is no draft, nor one already answered', async () => {
  const store = memoryStore();
  const before = world(store);
  before.connect();
  const answered = before.send('done');
  before.requests[0]!.resolve({ state: 'sent' });
  await answered;
  void before.send('hello');
  await settle();
  const after = world(store);
  const { messageId } = before.requests[1]!.params;
  after.page.messages = [{ id: messageId, role: 'user', text: 'hello', at: null, context: [] }];
  expect((await after.chat.drafts.flights()).map((each) => each.text)).toEqual(['hello']);
  after.connect();
  await settle();
  expect(await after.chat.drafts.flights()).toEqual([]);
  await after.chat.drafts.open('s');
  expect(after.chat.drafts.stacks.s).toEqual([]);
});

test('a message to an agent is marked in its thread and on the line left of it', async () => {
  const { chat, connect, requests, shown } = world();
  connect();
  const sending = chat.send(main, { to: 'agent', name: 'plan' }, 'go', { working: [] });
  expect(shown({ session: 's', agent: 'plan' })).toEqual([['go', 'Sending…']]);
  expect(shown()).toEqual([['@plan go', 'Sending…']]);
  requests[0]!.resolve({ state: 'sent' });
  await sending;
  expect(shown()).toEqual([['@plan go', '']]);
});

test('a withdrawn message leaves the queue at once, and comes back when it was too late', async () => {
  const { chat, connect, requests, queue, queued } = world();
  const server = connect();
  server.emit('chat.queued', queued('q1', 'first'));
  const late = chat.withdraw(main, 'q1');
  expect(queue()).toEqual([]);
  requests[0]!.resolve({ withdrawn: false });
  expect(await late).toBe('kept');
  expect(queue()).toEqual([['first', '']]);
  const taken = chat.withdraw(main, 'q1');
  requests[1]!.resolve({ withdrawn: true });
  expect(await taken).toBe('taken');
  expect(queue()).toEqual([]);
  server.emit('chat.withdrawn', { messageId: 'q1', text: 'first', reason: 'withdrawn' });
  expect([queue(), chat.thread(main).early]).toEqual([[], {}]);
});

test('a rewritten message shows its new text at once, and the old one when refused', async () => {
  const { chat, connect, requests, queue, queued } = world();
  const server = connect();
  server.emit('chat.queued', queued('q1', 'first'));
  const refused = chat.edit(main, 'q1', 'second');
  expect(queue()).toEqual([['second', '']]);
  requests[0]!.resolve({ edited: false });
  expect(await refused).toBe('gone');
  expect(queue()).toEqual([['first', '']]);
  const saved = chat.edit(main, 'q1', 'third');
  requests[1]!.resolve({ edited: true });
  expect(await saved).toBe('saved');
  expect(queue()).toEqual([['third', '']]);
});

test('a draft made after a reload keeps whom the message was for', async () => {
  vi.useFakeTimers();
  for (const agent of [null, 'build']) {
    const store = memoryStore();
    const before = world(store);
    before.connect();
    const from = { session: 's', agent };
    void before.chat.send(from, { to: 'all' }, 'stop now', { working: ['plan'] });
    await settle();
    const after = world(store);
    after.connect();
    await vi.advanceTimersByTimeAsync(5000);
    const key = agent ? `s/${agent}` : 's';
    await after.chat.drafts.open(key);
    expect(after.chat.drafts.stacks[key]).toMatchObject([{ text: '@all stop now' }]);
  }
});

test('a message to an agent that read it with another is said maybe not sent', async () => {
  vi.useFakeTimers();
  const store = memoryStore();
  const before = world(store);
  before.connect();
  void before.chat.send(main, { to: 'agent', name: 'plan' }, 'go', { working: [] });
  await settle();
  const after = world(store);
  after.page.messages = [{ id: 'last', role: 'user', text: 'go\nand more', at: null, context: [] }];
  after.connect();
  await vi.advanceTimersByTimeAsync(5000);
  expect(after.chat.thread(main).items.at(-1)).toMatchObject({
    text: 'Maybe not sent, kept in the drafts: @plan go',
  });
});

test('a message refused while a reload checks it is kept as a draft, images included', async () => {
  vi.useFakeTimers();
  const store = memoryStore();
  const before = world(store);
  before.connect();
  void before.send('hello', false, [image]);
  await settle();
  const after = world(store);
  const server = after.connect();
  await settle();
  const { messageId } = before.requests[0]!.params;
  server.emit('chat.queued', after.queued(messageId, 'hello\n[image]'));
  server.emit('chat.withdrawn', { messageId, text: 'hello\n[image]', reason: 'failed' });
  await vi.advanceTimersByTimeAsync(5000);
  await after.chat.drafts.open('s');
  expect(after.chat.drafts.stacks.s).toMatchObject([{ text: 'hello', images: [{ data: 'QUJD' }] }]);
});

test('a message stays held when its draft cannot be written', async () => {
  vi.useFakeTimers();
  const store = memoryStore();
  const before = world(store);
  before.connect();
  void before.send('hello', false, [image]);
  await settle();
  const after = world({
    ...store,
    add: () => Promise.reject(new Error('full')),
  });
  after.connect();
  await vi.advanceTimersByTimeAsync(5000);
  expect(await after.chat.drafts.flights()).toMatchObject([
    { text: 'hello', images: [{ data: 'QUJD' }] },
  ]);
});

test('`@all` leaves nothing in the thread of an agent the server does not reach', async () => {
  const { chat, connect, requests, shown } = world();
  const server = connect();
  const sending = chat.send(main, { to: 'all' }, 'stop', { working: ['plan', 'build'] });
  const { messageId } = requests[0]!.params;
  server.emit('chat.message', { agent: 'plan', messageId, role: 'user', text: 'stop' });
  requests[0]!.resolve({ state: 'sent' });
  await sending;
  expect(shown({ session: 's', agent: 'plan' })).toEqual([['stop', '']]);
  expect(shown({ session: 's', agent: 'build' })).toEqual([]);
  expect(shown()).toEqual([['stop', '']]);
});

test('a late refusal of `@all` by one agent leaves a draft for that agent alone', async () => {
  const { chat, connect, requests } = world();
  const server = connect();
  const sending = chat.send(main, { to: 'all' }, 'stop', { working: ['plan'] });
  const { messageId } = requests[0]!.params;
  requests[0]!.resolve({ state: 'sent' });
  await sending;
  server.emit('chat.withdrawn', { agent: 'plan', messageId, text: 'stop', reason: 'failed' });
  await settle();
  await chat.drafts.open('s/plan');
  expect(chat.drafts.stacks['s/plan']).toMatchObject([{ text: 'stop' }]);
});

test('one refusal of `@all` during a check says it may have been sent', async () => {
  vi.useFakeTimers();
  for (const how of ['cut', 'reload']) {
    const store = memoryStore();
    const before = world(store);
    const first = before.connect();
    const sending = before.chat.send(main, { to: 'all' }, 'stop', { working: ['plan'] });
    await settle();
    const { messageId } = before.requests[0]!.params;
    const checking = how === 'cut' ? before : world(store);
    if (how === 'cut') first.cut();
    await settle();
    const server = checking.connect();
    await settle();
    server.emit('chat.withdrawn', { agent: 'plan', messageId, text: 'stop', reason: 'failed' });
    await vi.advanceTimersByTimeAsync(5000);
    if (how === 'cut') expect(await sending).toBe(true);
    expect(checking.chat.checks[messageId]).toMatchObject({ state: 'unknown' });
  }
});
