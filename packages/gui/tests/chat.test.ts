import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  type Client,
  ERROR_CODES,
  type EventName,
  memoryTransportPair,
  type MethodResult,
  ProtocolError,
  type Transport,
} from '@rucher/protocol';
import { contextOf, currentStep } from '../src/chat/activity.ts';
import ChatView from '../src/chat/Chat.vue';
import ThreadPane from '../src/chat/ThreadPane.vue';
import ToolGroup from '../src/chat/ToolGroup.vue';
import { createReferences } from '../src/references/store.ts';
import { markdownBlocks, markdownSpans } from '../src/report/markdown.ts';
import { routeInput } from '../src/chat/route.ts';
import { attachForMain } from '../src/chat/attach.ts';
import {
  CHECK_READS,
  CHECK_RETRY_MS,
  CHECK_WAIT_MS,
  createChat,
  FOLLOW_MS,
  HISTORY_CHUNK,
} from '../src/chat/store.ts';
import { applyEvent, loadHistory, newThread, workItems } from '../src/chat/thread.ts';
import { longConversation, pageHistory } from '../src/mock/history.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { contextGauge, contextText } from '../src/desk/context.ts';
import { createDesk } from '../src/desk/store.ts';
import { treeOf } from '../src/tree/tree.ts';

function mockPlatform(stepMs = 1): Platform {
  return {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server, undefined, stepMs);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
  };
}

async function until(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 1000; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('timed out');
}

test('the main streams its reasoning, tools and reply, and the turn ends live', async () => {
  const chat = createChat();
  const desk = createDesk(mockPlatform(), { attach: chat.attach });
  await desk.start();
  const session = desk.state.selected!.session;
  expect(
    treeOf(desk.state)[0]!
      .sessions.slice(0, 1)
      .map((item) => [item.name, item.served]),
  ).toEqual([['cache', true]]);

  const main = { session, agent: null };
  await chat.open(main);
  const thread = chat.thread(main);
  expect(thread.mode).toBe('full');
  expect(thread.items.length).toBeGreaterThan(50);
  expect(thread).toMatchObject({ history: 'loaded', loaded: HISTORY_CHUNK, newest: 'm5' });
  expect(thread.start).toBe(thread.total! - HISTORY_CHUNK);
  const tail = thread.items.slice(-5);
  expect(tail.map((item) => item.kind)).toEqual([
    'message',
    'message',
    'tools',
    'message',
    'event',
  ]);
  expect(tail[1]).toMatchObject({ text: '', reasoning: { durationMs: 4000 } });
  expect(tail[2]).toMatchObject({ tools: [{ name: 'Read' }, { name: 'Bash', status: 'failed' }] });
  expect(tail[4]).toMatchObject({ text: 'Agent cache-tests finished' });

  const before = thread.items.length;
  await chat.send(main, { to: 'main' }, 'add a test', { working: [] });
  await until(
    () =>
      thread.items.length === before + 9 &&
      desk.state.snapshot!.runners[0]!.activity === 'idle' &&
      desk.state.snapshot!.workspaces[0]!.sessions[0]!.turn === null,
  );
  expect(thread.items.slice(before).map((item) => item.kind)).toEqual([
    'context',
    'message',
    'message',
    'tools',
    'message',
    'tools',
    'message',
    'tools',
    'message',
  ]);
  const view = workItems(thread.items.slice(before));
  expect(view[0]).toMatchObject({ kind: 'context', via: 'prompt' });
  expect(view[1]).toMatchObject({ role: 'user', text: 'add a test' });
  expect(view[2]).toMatchObject({
    kind: 'work',
    thoughts: [{ durationMs: 2400 }, { durationMs: 1800 }],
    tools: [{ name: 'Read' }, { name: 'Grep' }],
  });
  expect(view[3]).toMatchObject({ text: 'Two tests fail, fixing them.' });
  expect(view[4]).toMatchObject({
    kind: 'work',
    thoughts: [{ durationMs: 3100 }],
    tools: [
      { name: 'Bash', status: 'failed' },
      { name: 'Edit', status: 'done' },
      { name: 'Bash', status: 'done' },
    ],
  });
  expect(view[5]).toMatchObject({ text: 'Mocked reply to: add a test', streaming: false });
  expect(view).toHaveLength(6);
  expect(contextOf(desk.state, session, null)).toMatchObject({
    tokens: 160_000,
    compactAt: 367_000,
    compactSuggested: false,
  });
});

// A session in the middle of a turn, with two messages waiting.
async function busy() {
  const chat = createChat();
  // Slow enough for the gestures to land within the turn on a loaded machine.
  const desk = createDesk(mockPlatform(20), { attach: chat.attach });
  await desk.start();
  const main = { session: desk.state.selected!.session, agent: null };
  await chat.open(main);
  const thread = chat.thread(main);
  const at = (text: string) =>
    thread.items.findIndex((item) => item.kind === 'message' && item.text === text);
  const say = (text: string, mode?: 'steer') =>
    chat.send(main, { to: 'main' }, text, { working: [] }, [], mode);
  const waiting = () => thread.queued.map((item) => [item.text, item.state]);
  await say('add a test');
  await say('first');
  await say('second');
  return { chat, main, thread, at, say, waiting };
}

test('a steered message joins the running turn, a queued one can be rewritten and forced', async () => {
  const { chat, main, thread, at, say, waiting } = await busy();
  await say('now', 'steer');
  expect(waiting()).toEqual([
    ['first', 'queued'],
    ['second', 'queued'],
    ['now', 'forced'],
  ]);
  const [first, second] = thread.queued.map((item) => item.id);
  expect(await chat.edit(main, second!, 'second, reworded')).toBe('saved');
  expect(waiting()[1]).toEqual(['second, reworded', 'queued']);
  await chat.force(main, second);
  expect(waiting()[1]).toEqual(['second, reworded', 'forced']);

  await until(() => at('Mocked reply to: add a test') >= 0);
  expect(at('now')).toBeGreaterThan(at('add a test'));
  expect(at('now')).toBeLessThan(at('Mocked reply to: add a test'));
  await until(() => at('Mocked reply to: first') >= 0);
  expect(thread.queued).toEqual([]);
  expect(await chat.edit(main, first!, 'too late')).toBe('gone');
});

test('forcing a message already on its way interrupts the turn, which it then opens', async () => {
  const { chat, main, at, say } = await busy();
  await say('now', 'steer');
  await chat.force(main);
  await chat.force(main);
  await until(() => at('first') >= 0);
  expect(at('Mocked reply to: add a test')).toBe(-1);
});

test('after a stop the queue is held, and a new message goes ahead of it', async () => {
  const { chat, main, thread, at, say, waiting } = await busy();
  await chat.interrupt(main);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(waiting().map(([text]) => text)).toEqual(['first', 'second']);
  await say('instead');
  await until(() => at('Mocked reply to: second') >= 0);
  expect(thread.queued).toEqual([]);
  expect(at('instead')).toBeLessThan(at('first'));
});

test('the queue shows in the order it goes, which a released message changes', async () => {
  const { chat, main, say, waiting } = await busy();
  const { orderQueue } = await import('../src/chat/thread.ts');
  await say('third', 'steer');
  const thread = chat.thread(main);
  const ids = thread.queued.map((item) => item.id);
  orderQueue(thread, [ids[2]!, ids[0]!]);
  expect(waiting().map(([text]) => text)).toEqual(['third', 'first', 'second']);
});

test('a message sent during a turn waits above the composer, then enters where it was read', async () => {
  const chat = createChat();
  const desk = createDesk(mockPlatform(), { attach: chat.attach });
  await desk.start();
  const main = { session: desk.state.selected!.session, agent: null };
  await chat.open(main);
  const thread = chat.thread(main);
  const at = (text: string) =>
    thread.items.findIndex((item) => item.kind === 'message' && item.text === text);

  await chat.send(main, { to: 'main' }, 'add a test', { working: [] });
  await chat.send(main, { to: 'main' }, 'and the docs', { working: [] });
  await chat.send(main, { to: 'main' }, 'never mind', { working: [] });
  expect(thread.queued.map((item) => item.text)).toEqual(['and the docs', 'never mind']);
  expect(at('and the docs')).toBe(-1);
  await chat.withdraw(main, thread.queued[1]!.id);
  expect(thread.queued.map((item) => item.text)).toEqual(['and the docs']);

  await until(() => at('Mocked reply to: and the docs') >= 0);
  expect(thread.queued).toEqual([]);
  expect(at('and the docs')).toBeGreaterThan(at('Mocked reply to: add a test'));
  expect(at('never mind')).toBe(-1);
  desk.stop();
});

test('assistant markdown is escaped and keeps a small subset', () => {
  expect(markdownBlocks('**bold** <script>')).toEqual([
    { type: 'text', text: '**bold** <script>' },
  ]);
  expect(markdownSpans('**bold** <script>')).toEqual([
    { type: 'strong', children: [{ type: 'text', text: 'bold' }] },
    { type: 'text', text: ' <script>' },
  ]);
});

test('the context gauge reads against the threshold, and suggests compaction only when idle', () => {
  const gauge = {
    tokens: 300_000,
    compactAt: 367_000,
    window: 400_000,
    autoCompact: true,
    compactSuggested: true,
  };
  expect(contextGauge(gauge, true)).toEqual({
    text: 'ctx 300k / 367k',
    warning: 'compaction suggested: /session:compact',
  });
  expect(contextGauge(gauge, false).warning).toBeNull();
  expect(
    contextGauge({ tokens: 90_000, autoCompact: false, compactSuggested: false }, true),
  ).toEqual({ text: 'ctx 90k', warning: null });
});

test('the status line reads the context against its total', () => {
  const gauge = { tokens: 100_000, window: 200_000, autoCompact: false, compactSuggested: false };
  expect(contextText(gauge)).toBe('ctx 100k/200k');
  expect(contextText({ ...gauge, window: undefined, compactAt: 367_000 })).toBe('ctx 100k/367k');
  expect(contextText({ ...gauge, window: undefined })).toBe('ctx 100k');
});

test("an agent's thread streams apart from the main's, and @all reaches both", async () => {
  const chat = createChat();
  const desk = createDesk(mockPlatform(), { attach: chat.attach });
  await desk.start();
  const session = desk.state.selected!.session;
  const [agent] = treeOf(desk.state)[0]!.sessions[0]!.view!.agents;
  const target = { session, agent: agent!.name };
  const main = { session, agent: null };
  await chat.open(target);
  const thread = chat.thread(target);
  expect(thread.mode).toBe('full');

  const replied = (text: string) => (item: (typeof thread.items)[number]) =>
    item.kind === 'message' && item.text === `Mocked reply to: ${text}` && !item.streaming;
  const route = routeInput(`@${agent!.name} look again`, null, [agent!.name]);
  expect(route).toEqual({ target: { to: 'agent', name: agent!.name }, text: 'look again' });
  if (!('target' in route)) throw new Error('expected a routed message');
  await chat.send(main, route.target, route.text, { working: [agent!.name] });
  await until(
    () =>
      thread.items.some(replied('look again')) &&
      desk.state.activities[`${session}/${agent!.name}`] === 'idle',
  );
  expect(chat.thread(main).items.at(-1)).toMatchObject({ text: `@${agent!.name} look again` });

  const all = routeInput('@all stop and report', agent!.name, [agent!.name]);
  if (!('target' in all)) throw new Error('expected a routed message');
  await chat.send(target, all.target, all.text, { working: [agent!.name] });
  await until(
    () =>
      thread.items.some(replied('stop and report')) &&
      chat.thread(main).items.some(replied('stop and report')),
  );
  const go = routeInput('go on', agent!.name, [agent!.name]);
  expect('target' in go && go.target).toEqual({
    to: 'agent',
    name: agent!.name,
  });
});

test('Esc leaves vim modes first, then the composer, and never stops a run', async () => {
  const { escapeAction } = await import('../src/chat/composer.ts');
  expect(escapeAction({ mode: 'insert', pending: false })).toBe('vim');
  expect(escapeAction({ mode: 'visual', pending: false })).toBe('vim');
  expect(escapeAction({ mode: 'normal', pending: true })).toBe('vim');
  expect(escapeAction({ mode: 'normal', pending: false })).toBe('leave');
  expect(escapeAction(null)).toBe('leave');
});

test('a turn end reads history again and appends its new event lines', async () => {
  const listeners = new Map<string, (payload: unknown) => void>();
  const histories = [
    [{ id: 'h1', role: 'user', text: 'go', at: null, context: [] }],
    [
      { id: 'h1', role: 'user', text: 'go', at: null, context: [] },
      {
        id: 'h2',
        role: 'user',
        text: 'Agent cache-tests finished',
        at: null,
        kind: 'event',
        context: [],
      },
    ],
  ];
  const requests: string[] = [];
  const client = {
    on(event: string, listener: (payload: unknown) => void) {
      listeners.set(event, listener);
      return () => {};
    },
    request(method: string) {
      requests.push(method);
      return Promise.resolve({ messages: histories.shift() ?? [] });
    },
  } as unknown as Client;
  const chat = createChat();
  chat.attach(client);
  const main = { session: 's1', agent: null };
  await chat.open(main);

  listeners.get('turn.changed')!({ session: 's1', agent: 'cache-tests', turn: null });
  expect(requests).toEqual(['chat.history']);
  listeners.get('turn.changed')!({ session: 's1', turn: null });
  await until(() => chat.thread(main).items.length === 2);
  expect(chat.thread(main).items[1]).toMatchObject({ kind: 'event', id: 'h2' });
  expect(requests).toEqual(['chat.history', 'chat.history']);
});

afterEach(() => {
  vi.useRealTimers();
});

test('after a reconnect the open thread reads its history again, once', async () => {
  const servers: Transport[] = [];
  const platform = mockPlatform();
  const chat = createChat();
  const desk = createDesk(
    {
      ...platform,
      async connect() {
        const [client, server] = memoryTransportPair();
        serveMock(server, undefined, 1);
        servers.push(server);
        return client;
      },
    },
    { attach: chat.attach },
  );
  await desk.start();
  const main = { session: desk.state.selected!.session, agent: null };
  await chat.open(main);
  const thread = chat.thread(main);
  const ids = thread.items.map((item) => item.id);
  thread.items.push({ kind: 'notice', id: 'gone', text: 'streamed before the loss' });

  servers[0]!.close();
  await until(() => desk.state.connection === 'open' && servers.length === 2);
  await until(() => thread.history === 'loaded');
  expect(thread.items.map((item) => item.id)).toEqual(ids);
  desk.stop();
});

// A transcript in its terminal: chat.history answers what the file holds now.
function transcriptClient(messages: MethodResult<'chat.history'>['messages']) {
  const listeners = new Map<string, ((payload: unknown) => void)[]>();
  let reads = 0;
  const client = {
    request(method: string) {
      if (method !== 'chat.history') return Promise.reject(new Error(method));
      reads++;
      return Promise.resolve({ messages: [...messages] });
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
  return { client, emit, reads: () => reads };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

test('a followed transcript adds new entries on a timer and on its session changes', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const messages: MethodResult<'chat.history'>['messages'] = [
    { id: 'h1', role: 'user', text: 'hello', at: null, context: [] },
  ];
  const { client, emit, reads } = transcriptClient(messages);
  const chat = createChat();
  chat.attach(client);
  const target = { session: 'term', agent: null };
  await chat.open(target);
  chat.follow(target);
  const thread = chat.thread(target);

  messages.push({ id: 'h2', role: 'assistant', text: 'hi', at: null, context: [] });
  await vi.advanceTimersByTimeAsync(FOLLOW_MS);
  await settle();
  expect(thread.items.map((item) => item.id)).toEqual(['h1', 'h2']);

  messages.push({ id: 'h3', role: 'user', text: 'more', at: null, context: [] });
  const change = { seq: 9, at: '', workspace: 'w', id: 'term', op: 'update', payload: null };
  emit('changes', { changes: [{ ...change, session: 'other', entity: 'session' }] });
  await settle();
  expect(thread.items).toHaveLength(2);
  emit('changes', { changes: [{ ...change, session: 'term', entity: 'session' }] });
  await settle();
  expect(thread.items.map((item) => item.id)).toEqual(['h1', 'h2', 'h3']);

  messages.push({ id: 'h4', role: 'assistant', text: 'done', at: null, context: [] });
  const before = reads();
  emit('changes', { changes: [{ ...change, session: 'term', entity: 'session' }] });
  emit('turn.changed', { session: 'term', turn: null });
  await settle();
  expect(reads()).toBe(before + 1);
  expect(thread.items.map((item) => item.id)).toEqual(['h1', 'h2', 'h3', 'h4']);

  chat.follow(null);
  const count = reads();
  await vi.advanceTimersByTimeAsync(FOLLOW_MS * 3);
  expect(reads()).toBe(count);
});

test('vim motions are off until they are turned on', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = treeOf(desk.state)[0]!.sessions.find((item) => item.served)!;
  desk.select({ session: session.id, agent: null });
  const html = await renderToString(
    createSSRApp(ChatView, {
      desk,
      chat: createChat(),
      references: createReferences(),
    }),
  );
  desk.stop();
  expect(html).not.toContain('data-testid="vim-mode"');
});

test("the session's thread goes by its name", async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = treeOf(desk.state)[0]!.sessions.find((item) => item.served)!;
  const chat = createChat();
  desk.select({ session: session.id, agent: null });
  const reply = { id: 'a1', role: 'assistant' as const, text: 'Done.', at: null, context: [] };
  loadHistory(chat.thread({ session: session.id, agent: null }), {
    messages: [reply],
    start: 0,
    total: 1,
  });
  const html = await renderToString(
    createSSRApp(ChatView, {
      desk,
      chat,
      references: createReferences(),
    }),
  );
  expect(html).toMatch(/id="chat-title"[^>]*>cache</);
  expect(html).toContain('data-testid="composer-form"');
  expect(html).not.toContain('data-testid="addressee"');
  desk.stop();
});

test('the composer keymap leaves Alt+arrows to the app shortcuts', async () => {
  const { defaultKeymap } = await import('@codemirror/commands');
  const { withoutAltArrows } = await import('../src/chat/composer.ts');
  expect(defaultKeymap.some((b) => /Alt-Arrow(Up|Down)/.test(`${b.key} ${b.mac} ${b.linux}`))).toBe(
    true,
  );
  const kept = withoutAltArrows(defaultKeymap);
  expect(kept.some((b) => /Alt-Arrow(Up|Down)/.test(`${b.key} ${b.mac} ${b.linux} ${b.win}`))).toBe(
    false,
  );
  expect(kept.some((b) => b.key === 'ArrowUp')).toBe(true);
  expect(kept.some((b) => b.key === 'Alt-l' || b.mac === 'Ctrl-l')).toBe(false);
  expect(kept.some((b) => b.key === 'Escape')).toBe(false);
});

// A server paging a long conversation: the requests it got, and an answer held back on demand.
function pagedClient(entries: MethodResult<'chat.history'>['messages']) {
  const listeners = new Map<string, ((payload: unknown) => void)[]>();
  const requests: Record<string, unknown>[] = [];
  const hold: { release?: () => void } = {};
  let held = false;
  let rewritten = false;
  const client = {
    async request(method: string, params: Record<string, unknown>) {
      if (method !== 'chat.history') throw new Error(method);
      requests.push(params);
      const page = pageHistory(rewritten ? entries.slice(0, -1) : entries, {
        ...(params.limit === undefined ? {} : { limit: params.limit as number }),
        ...(params.before === undefined ? {} : { before: params.before as string }),
        ...(params.after === undefined ? {} : { after: params.after as string }),
      });
      if (held && params.before !== undefined) {
        await new Promise<void>((resolve) => (hold.release = resolve));
      }
      return page;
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
  return {
    client,
    emit,
    requests,
    holdOlder: () => (held = true),
    rewrite: () => (rewritten = true),
    hold,
  };
}

test('a thread opens on the newest chunk and loads the previous ones, one at a time', async () => {
  const entries = longConversation(40, 'h');
  const served = pagedClient(entries);
  const chat = createChat();
  chat.attach(served.client);
  const target = { session: 's1', agent: null };
  await chat.open(target);
  const thread = chat.thread(target);
  expect(served.requests).toEqual([{ session: 's1', limit: HISTORY_CHUNK }]);
  expect(thread).toMatchObject({
    start: entries.length - HISTORY_CHUNK,
    total: entries.length,
    oldest: entries[entries.length - HISTORY_CHUNK]!.id,
    newest: entries.at(-1)!.id,
    loaded: HISTORY_CHUNK,
  });
  const first = thread.items[0];

  served.holdOlder();
  const loading = chat.loadOlder(target, 60);
  await settle();
  expect(thread.older).toBe('loading');
  await chat.loadOlder(target, 60);
  expect(served.requests.filter((request) => request.before !== undefined)).toHaveLength(1);
  served.emit('chat.delta', { session: 's1', messageId: 'live', text: 'Streaming' });
  served.hold.release!();
  await loading;
  expect(thread.older).toBe('idle');
  expect(served.requests.at(-1)).toMatchObject({
    before: entries[entries.length - HISTORY_CHUNK]!.id,
    limit: 60,
  });
  expect(thread.start).toBe(entries.length - HISTORY_CHUNK - 60);
  expect(thread.loaded).toBe(HISTORY_CHUNK + 60);
  expect(thread.items.at(-1)).toMatchObject({ id: 'live', text: 'Streaming' });
  expect(thread.items.indexOf(first!)).toBeGreaterThan(30);
});

test('a chunk landing for a thread that was read again meanwhile is dropped', async () => {
  const served = pagedClient(longConversation(40, 'h'));
  const chat = createChat();
  chat.attach(served.client);
  const target = { session: 's1', agent: null };
  await chat.open(target);
  const thread = chat.thread(target);
  served.holdOlder();
  const loading = chat.loadOlder(target, 60);
  await settle();
  thread.oldest = 'elsewhere';
  served.hold.release!();
  await loading;
  expect(thread.start).toBe(thread.total! - HISTORY_CHUNK);
  expect(thread.older).toBe('idle');
});

test('a compaction shows its line once, live then from the history, and the gauge asks for nothing', async () => {
  const entries = longConversation(40, 'h');
  const served = pagedClient(entries);
  const chat = createChat();
  chat.attach(served.client);
  const target = { session: 's1', agent: null };
  await chat.open(target);
  const thread = chat.thread(target);
  served.emit('turn.changed', { session: 's1', turn: null });
  await settle();
  expect(served.requests.at(-1)).toEqual({
    session: 's1',
    after: entries.at(-1)!.id,
    limit: HISTORY_CHUNK,
  });

  const line = {
    role: 'user' as const,
    text: 'Compacted (auto): 367k tokens',
    kind: 'event' as const,
  };
  const shown = () => thread.items.filter((item) => item.id === 'compacted');
  served.emit('chat.message', { session: 's1', messageId: 'compacted', ...line });
  served.emit('chat.message', { session: 's1', messageId: 'compacted', ...line });
  expect(shown()).toHaveLength(1);
  const asked = served.requests.length;
  const gauge = { session: 's1', autoCompact: true, compactSuggested: false };
  served.emit('context', { ...gauge, tokens: 500 });
  served.emit('context', { ...gauge, tokens: 10 });
  await settle();
  expect(served.requests).toHaveLength(asked);

  entries.push({ id: 'compacted', at: null, context: [], ...line });
  served.emit('turn.changed', { session: 's1', turn: null });
  await settle();
  expect(thread).toMatchObject({ newest: 'compacted', total: entries.length });
  expect(shown()).toHaveLength(1);
});

test('a history that was rewritten resets the thread to its newest chunk', async () => {
  const entries = longConversation(40, 'h');
  const served = pagedClient(entries);
  const chat = createChat();
  chat.attach(served.client);
  const target = { session: 's1', agent: null };
  await chat.open(target);
  const thread = chat.thread(target);
  served.rewrite();
  served.emit('turn.changed', { session: 's1', turn: null });
  await settle();
  expect(thread.history).toBe('loaded');
  expect(thread.newest).toBe(entries.at(-2)!.id);
  expect(thread.total).toBe(entries.length - 1);
  expect(thread.loaded).toBe(HISTORY_CHUNK);
});

test('the main and the agents open in full', async () => {
  const chat = createChat();
  expect(chat.thread({ session: 's', agent: null }).mode).toBe('full');
  expect(chat.thread({ session: 's', agent: 'a' }).mode).toBe('full');
});

test('the thread shows each stretch as a Thought row and an action row, and a spacer for the unloaded', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = treeOf(desk.state)[0]!.sessions.find((item) => item.served)!;
  desk.select({ session: session.id, agent: null });
  const chat = createChat();
  const thread = chat.thread({ session: session.id, agent: null });
  const at = null;
  loadHistory(thread, {
    messages: [
      { id: 'u1', role: 'user', text: 'fix it', at, context: [] },
      {
        id: 't1',
        role: 'assistant',
        text: '',
        at,
        context: [],
        reasoning: 'Look.',
        reasoningMs: 5000,
      },
      {
        id: 'c1',
        role: 'assistant',
        context: [],
        text: '',
        at,
        tools: [
          {
            id: 'k1',
            name: 'Read',
            act: { text: 'read a.ts', now: 'reading a.ts', many: 'read {n} files', key: '/a.ts' },
            line: 'reads `/a.ts`',
            category: 'read',
            target: '/a.ts',
            raw: { file_path: '/a.ts' },
            status: 'done',
          },
          {
            id: 'k2',
            name: 'Edit',
            act: { text: 'edited a.ts', now: 'editing a.ts', many: 'edited {n} files' },
            line: 'edits `/a.ts`',
            category: 'edit',
            target: '/a.ts',
            raw: { file_path: '/a.ts' },
            status: 'done',
          },
          {
            id: 'k3',
            name: 'Grep',
            act: { text: 'searched the code', now: 'searching the code' },
            line: 'searches',
            category: 'search',
            raw: { pattern: 'x' },
            status: 'failed',
            error: 'boom',
          },
        ],
      },
      { id: 'a1', role: 'assistant', text: 'Done.', at, context: [] },
    ],
    start: 40,
    total: 44,
  });
  const render = () =>
    renderToString(
      createSSRApp(ChatView, {
        desk,
        chat,
        references: createReferences(),
      }),
    );
  const html = await render();
  expect(html).toMatch(/>Thought for 5s</);
  expect(html).toMatch(
    /data-testid="tool-group-summary"[^>]*><span class="strong"[^>]*>Read a.ts<\/span>, edited a.ts</,
  );
  expect(html).toContain('✗ failed: searching the code · boom');
  expect(html).not.toContain('data-testid="reasoning"');
  expect(html).toMatch(/class="spacer" style="height:1600px;"/);
  expect(html).toContain('4 of 44 entries shown');

  thread.mode = 'messages';
  const messages = await render();
  expect(messages).not.toContain('data-testid="work"');
  expect(messages).toContain('Done.');
  desk.stop();
});

test('a rewritten history keeps the live turn, and a stale older load leaves the new one alone', async () => {
  const entries = longConversation(40, 'h');
  const served = pagedClient(entries);
  const chat = createChat();
  chat.attach(served.client);
  const target = { session: 's1', agent: null };
  await chat.open(target);
  const thread = chat.thread(target);
  served.emit('chat.delta', { session: 's1', messageId: 'live', text: 'Streaming' });
  served.rewrite();
  served.emit('turn.changed', { session: 's1', turn: null });
  await settle();
  expect(thread.items.at(-1)).toMatchObject({ id: 'live', text: 'Streaming' });
  expect(thread.items.filter((item) => item.id === 'live')).toHaveLength(1);
  expect(thread.total).toBe(entries.length - 1);

  served.holdOlder();
  const stale = chat.loadOlder(target, 60);
  await settle();
  thread.older = 'idle';
  thread.oldest = 'elsewhere';
  served.hold.release!();
  await stale;
  expect(thread.older).toBe('idle');
});

test('submit sends a message, and nothing for a blank field', async () => {
  const chat = createChat();
  const desk = createDesk(mockPlatform(), { attach: chat.attach });
  await desk.start();
  const main = { session: desk.state.selected!.session, agent: null };
  let cleared = 0;
  const submission = {
    agents: [],
    workspace: 'shop',
    working: [],
    images: [],
    beforeSend: () => void cleared++,
  };
  expect(await chat.submit(main, '   ', submission)).toBe('empty');
  expect(cleared).toBe(0);
  expect(await chat.submit(main, 'add a test', submission)).toBe('sent');
  expect(cleared).toBe(1);
  desk.stop();
});

test('a tool group sums calls up by category, whatever the tool, and shows its failure', async () => {
  const tools = [
    {
      id: 'k1',
      name: 'mcp__x__frobnicate',
      line: 'uses mcp__x__frobnicate',
      category: 'other' as const,
      raw: { knob: 3 },
      status: 'failed' as const,
      output: 'knob stuck',
    },
  ];
  const html = await renderToString(createSSRApp(ToolGroup, { tools, waiting: () => false }));
  expect(html).toContain('✗ Failed: uses mcp__x__frobnicate · knob stuck');
  const waiting = await renderToString(
    createSSRApp(ToolGroup, {
      tools: [{ ...tools[0]!, status: 'started' as const }],
      waiting: (tool: { id: string }) => tool.id === 'k1',
    }),
  );
  expect(waiting).toContain('Waiting for your permission');
});

test('a detached terminal session is attached before its message, whole and to the main', async () => {
  const chat = createChat();
  const calls: string[] = [];
  const desk = createDesk(mockPlatform(), {
    attach: (client) => {
      const request = client.request.bind(client);
      client.request = ((method: never, params: never) => {
        calls.push(method);
        return request(method, params);
      }) as typeof client.request;
      chat.attach(client);
    },
  });
  await desk.start();
  const idOf = (name: string) => desk.state.sessions.find((item) => item.name === name)!.id;
  const cleared: string[] = [];
  const submission = (session: string) => ({
    agents: ['redis-plan'],
    workspace: 'shop',
    working: [],
    images: [],
    mainOnly: true,
    attach: () => desk.resumeSession(session, { takeOver: true }),
    beforeSend: () => void cleared.push(session),
  });

  const free = idOf('term-free');
  const text = '@redis-plan go on';
  expect(await chat.submit({ session: free, agent: null }, text, submission(free))).toBe('sent');
  expect(calls.filter((name) => name === 'session.resume' || name === 'chat.send')).toEqual([
    'session.resume',
    'chat.send',
  ]);
  expect(chat.thread({ session: free, agent: null }).items).toContainEqual(
    expect.objectContaining({ role: 'user', text }),
  );
  expect(desk.state.sessions.find((item) => item.id === free)).toMatchObject({
    mode: 'server',
    holder: 'server',
  });

  calls.length = 0;
  const refusing = {
    ...submission(free),
    attach: () => Promise.reject(new Error('Session is still open in process 4242')),
  };
  expect(await chat.submit({ session: free, agent: null }, 'hello', refusing)).toBe('refused');
  expect(calls).not.toContain('chat.send');
  expect(cleared).toEqual([free]);
  desk.stop();
});

test('the reply line of a message to an agent takes the place of its trace', async () => {
  const chat = createChat();
  let fails = true;
  let reply: ((event: { session: string; line: unknown }) => void) | undefined;
  const desk = createDesk(mockPlatform(), {
    attach: (client) => {
      const request = client.request.bind(client);
      client.request = ((method: string, params: never) => {
        if (method !== 'chat.send') return request(method as never, params);
        return fails ? Promise.reject(new Error('busy')) : Promise.resolve({});
      }) as typeof client.request;
      const on = client.on.bind(client);
      client.on = ((event: string, listener: never) => {
        if (event === 'reply.changed') reply = listener;
        return on(event as never, listener);
      }) as typeof client.on;
      chat.attach(client);
    },
  });
  await desk.start();
  const main = { session: desk.state.sessions[0]!.id, agent: null };
  const send = () => chat.send(main, { to: 'agent', name: 'plan' }, 'go on', { working: [] });
  const traces = () =>
    chat.thread(main).items.filter((item) => item.kind === 'message' && item.text.includes('go on'))
      .length;
  const line = { to: { type: 'agent', name: 'plan' }, text: 'go on', sent: 'go on', state: 'sent' };
  const at = new Date().toISOString();

  expect(await send()).toBe(true);
  expect(traces()).toBe(0);
  fails = false;
  await send();
  expect(traces()).toBe(1);
  reply!({ session: main.session, line: { ...line, id: 'one', at } });
  expect(traces()).toBe(0);

  await send();
  reply!({ session: main.session, line: { ...line, id: 'one', at, state: 'done' } });
  expect(traces()).toBe(1);
  desk.stop();
});

test('the composer shows on every session a message can reach', async () => {
  const chat = createChat();
  const desk = createDesk(mockPlatform(), { attach: chat.attach });
  await desk.start();
  const render = (name: string) => {
    const session = desk.state.sessions.find((item) => item.name === name)!.id;
    desk.select({ session, agent: null });
    return renderToString(
      createSSRApp(ChatView, {
        desk,
        chat,
        references: createReferences(),
      }),
    );
  };
  expect(await render('term-free')).toContain('data-testid="composer-form"');
  expect(await render('old-search')).toContain('data-testid="composer-form"');
  expect(await render('term-open')).not.toContain('data-testid="composer-form"');
  desk.stop();
});

test('a terminal session is attached even when its message then fails', async () => {
  const chat = createChat();
  const desk = createDesk(mockPlatform(), {
    attach: (client) => {
      const request = client.request.bind(client);
      client.request = ((method: string, params: never) =>
        method === 'chat.send'
          ? Promise.reject(new Error('the main is closing'))
          : request(method as never, params)) as typeof client.request;
      chat.attach(client);
    },
  });
  await desk.start();
  const session = desk.state.sessions.find((item) => item.name === 'term-free')!.id;
  const main = { session, agent: null };
  desk.select(main);
  const result = await chat.submit(main, 'go on', {
    agents: ['redis-plan'],
    workspace: 'shop',
    working: [],
    images: [],
    mainOnly: true,
    attach: () => attachForMain(desk, main),
    beforeSend: () => expect(desk.state.selected).toEqual(main),
  });
  expect(result).toBe('failed');
  expect(desk.state.selected).toEqual(main);
  expect(JSON.stringify(chat.thread(main).items)).toContain('the main is closing');

  desk.stop();
});

test('a compaction shows from the click to its line, in the thread', async () => {
  const chat = createChat();
  const desk = createDesk(mockPlatform(), { attach: chat.attach });
  await desk.start();
  const target = desk.state.selected!;
  const { session } = target;
  const thread = chat.thread(target);
  const render = () =>
    renderToString(
      createSSRApp(ChatView, {
        desk,
        chat,
        references: createReferences(),
      }),
    );
  // A held permission would be the activity shown.
  desk.state.snapshot!.runners.find((runner) => !runner.agent)!.permissions = [];
  const asked = chat.compact(target);
  expect(thread.compactAsked).toBe(true);
  await until(() => desk.state.compactions[`${session}/`] === true);
  await asked;
  expect(thread.compactAsked).toBe(false);
  const during = await render();
  expect(during).toMatch(/class="work"[^>]*>Compacting…/);

  await until(() => desk.state.compactions[`${session}/`] === false);
  await until(() => thread.items.some((item) => item.kind === 'event'));
  expect(thread.items.at(-1)).toMatchObject({ text: 'Compacted (manual): 180k → 25k tokens' });
  expect(desk.state.contexts[`${session}/`]?.tokens).toBe(25_000);

  await chat.compact(target, undefined, true);
  expect(thread.compactAsked).toBe(false);
  desk.stop();
});

test('a refused compaction is no longer asked', async () => {
  const chat = createChat();
  chat.attach({
    on: () => () => {},
    request: () => Promise.reject(new Error('cannot compact')),
  } as unknown as Client);
  const target = { session: 's1', agent: null };
  await chat.compact(target);
  expect(chat.thread(target).compactAsked).toBe(false);
  expect(chat.thread(target).items.at(-1)).toMatchObject({
    kind: 'notice',
    text: 'cannot compact',
  });
});

test('the harness commands are read when asked again, kept meanwhile, and never fail the popup', async () => {
  const chat = createChat();
  const usage = [{ name: 'usage', description: 'Show usage' }];
  let answer: () => Promise<unknown> = () => Promise.resolve({ commands: usage });
  const request = vi.fn(() => answer());
  chat.attach({ on: () => () => {}, request } as unknown as Client);
  const target = { session: 's1', agent: 'plan' };
  expect(await chat.commands(target, true)).toEqual(usage);
  expect(request).toHaveBeenCalledWith('chat.commands', {
    session: 's1',
    target: { to: 'agent', name: 'plan' },
  });
  expect(await chat.commands(target, false)).toEqual(usage);
  expect(request).toHaveBeenCalledTimes(1);
  answer = () => Promise.reject(new Error('unknown method'));
  expect(await chat.commands(target, true)).toEqual(usage);
  expect(await chat.commands({ session: 's1', agent: null }, true)).toEqual([]);
  answer = () => new Promise(() => {});
  expect(await chat.commands(target, true)).toEqual(usage);
  expect(chat.thread(target).items).toEqual([]);
});

test('a refused message is a draft for the client that sent it only, a notice for any other', async () => {
  const listeners = new Map<string, (payload: unknown) => void>();
  let answer = (): void => {};
  const chat = createChat();
  chat.attach({
    on: (event: string, listener: (payload: unknown) => void) => listeners.set(event, listener),
    request: (method: string) =>
      method === 'chat.send'
        ? new Promise<object>((resolve) => (answer = () => resolve({})))
        : Promise.resolve({ messages: [] }),
  } as unknown as Client);
  const main = { session: 's', agent: null };
  const refused = (messageId: string, text: string) =>
    listeners.get('chat.withdrawn')!({ session: 's', messageId, text, reason: 'failed' });
  const notices = () =>
    chat.thread(main).items.flatMap((item) => (item.kind === 'notice' ? [item.text] : []));
  const image = { mediaType: 'image/png' as const, data: 'QUJD' };

  refused('other', 'from another client\n[image]');
  expect(notices()).toEqual(['Not sent: from another client']);
  await chat.drafts.open('s');
  expect(chat.drafts.stacks.s).toEqual([]);

  const uuid = vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce('0-0-0-0-own');
  const own = chat.send(main, { to: 'main' }, 'mine', { working: [] }, [image]);
  uuid.mockRestore();
  // Its send still waits: that failure is the sender's to handle.
  refused('0-0-0-0-own', 'mine\n[image]');
  answer();
  await own;
  expect(notices()).toHaveLength(1);
  refused('0-0-0-0-own', 'mine\n[image]');
  await until(() => notices().length === 2);
  expect(chat.drafts.stacks.s).toMatchObject([{ text: 'mine', images: [{ data: 'QUJD' }] }]);
  expect(notices()[1]).toBe('Not sent, kept in the drafts: mine');
});

test('a message rewritten by another client shows the text of the server', async () => {
  const listeners = new Map<string, (payload: unknown) => void>();
  const chat = createChat();
  chat.attach({
    on: (event: string, listener: (payload: unknown) => void) => listeners.set(event, listener),
    request: () => Promise.resolve({ messages: [] }),
  } as unknown as Client);
  const main = { session: 's', agent: null };
  const image = { mediaType: 'image/png' as const, data: 'QUJD' };
  vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce('0-0-0-0-own');
  await chat.send(main, { to: 'main' }, 'mine', { working: [] }, [image]);
  vi.restoreAllMocks();
  const queued = (text: string) =>
    listeners.get('chat.queued')!({
      session: 's',
      messageId: '0-0-0-0-own',
      text,
      at: '',
      state: 'queued',
    });
  queued('mine\n[image]');
  expect(chat.thread(main).queued).toMatchObject([{ text: 'mine', images: [image] }]);
  queued('theirs\n[image]');
  expect(chat.thread(main).queued).toEqual([
    { id: '0-0-0-0-own', text: 'theirs\n[image]', state: 'queued', at: '' },
  ]);
});

test('images the server numbered anew keep their place in the text shown', async () => {
  const chat = createChat();
  const listeners = new Map<string, (payload: unknown) => void>();
  chat.attach({
    on: (event: string, listener: (payload: unknown) => void) => listeners.set(event, listener),
    request: () => Promise.resolve({ messages: [] }),
  } as unknown as Client);
  const main = { session: 's', agent: null };
  const image = { mediaType: 'image/png' as const, data: 'QUJD' };
  vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce('0-0-0-0-own');
  await chat.send(main, { to: 'main' }, 'not [Image #1]: [Image #2]', { working: [] }, [
    { ...image, number: 2 },
  ]);
  vi.restoreAllMocks();
  listeners.get('chat.queued')!({
    session: 's',
    messageId: '0-0-0-0-own',
    text: 'not [Image #1]: [Image #4]',
    at: '',
    state: 'queued',
    images: 1,
    firstImage: 4,
  });
  expect(chat.thread(main).queued).toMatchObject([
    { text: 'not [Image #1]: [Image #4]', firstImage: 4, images: [{ ...image, number: 4 }] },
  ]);
  expect(chat.thread(main).nextImage).toBe(5);
  listeners.get('chat.withdrawn')!({
    session: 's',
    messageId: '0-0-0-0-own',
    text: 'not [Image #1]: [Image #4]',
    reason: 'withdrawn',
  });
  expect(chat.thread(main).nextImage).toBe(4);
});

// A server that keeps what it received across connections, each cut by the test.
function cuttable() {
  const chat = createChat();
  const received: { id: string; text: string }[] = [];
  const page = { messages: [] as object[], queued: [] as object[] };
  const history = vi.fn((_params: object): Promise<object> => Promise.resolve(page));
  function connect() {
    const listeners = new Map<string, (payload: unknown) => void>();
    const rejects: ((error: Error) => void)[] = [];
    const client = {
      isClosed: false,
      on: (event: string, listener: (payload: unknown) => void) => listeners.set(event, listener),
      request(method: string, params: { messageId: string; text: string }) {
        if (client.isClosed) return Promise.reject(new Error('Connection closed'));
        return new Promise((resolve, reject) => {
          rejects.push(reject);
          if (method === 'chat.send') received.push({ id: params.messageId, text: params.text });
          else history(params).then(resolve, reject);
        });
      },
    };
    chat.attach(client as unknown as Client);
    return {
      emit: (event: string, payload: unknown) => listeners.get(event)!(payload),
      cut() {
        client.isClosed = true;
        for (const reject of rejects) reject(new Error('Connection closed'));
      },
    };
  }
  const entry = ({ id, text }: { id: string; text: string }) => ({
    id,
    role: 'user',
    text,
    at: null,
    context: [],
  });
  return { chat, received, page, history, connect, entry };
}

const cutMain = { session: 's', agent: null };
const cutSend = (chat: ReturnType<typeof createChat>, text = 'hello') =>
  chat.send(cutMain, { to: 'main' }, text, { working: [] });

test('a send cut after delivery is sent, once in the thread, from the history or the queue', async () => {
  for (const where of ['history', 'queue']) {
    const { chat, received, page, connect, entry } = cuttable();
    const first = connect();
    await chat.open(cutMain);
    const sending = cutSend(chat);
    first.cut();
    await settle();
    expect(Object.values(chat.checks)).toEqual([{ key: 's', text: 'hello', state: 'checking' }]);
    const { id, text } = received[0]!;
    if (where === 'history') page.messages = [entry(received[0]!)];
    else page.queued = [{ messageId: id, text, at: '', state: 'queued' }];
    connect();
    expect(await sending).toBe(false);
    expect(chat.checks).toEqual({});
    await settle();
    const { items, queued } = chat.thread(cutMain);
    expect([...items, ...queued].map((item) => item.id)).toEqual([id]);
    expect(received).toHaveLength(1);
  }
});

test('a check is dismissed once settled, never while it runs', async () => {
  const { chat, connect } = cuttable();
  const first = connect();
  const sending = cutSend(chat);
  first.cut();
  await settle();
  const [id] = Object.keys(chat.checks);
  chat.dismissCheck(id!);
  expect(chat.checks[id!]).toMatchObject({ state: 'checking' });
  connect();
  expect(await sending).toBe(true);
  expect(chat.checks[id!]).toMatchObject({ state: 'missing' });
  chat.dismissCheck(id!);
  expect(chat.checks).toEqual({});
});

test('the check reads the conversation the message went to', async () => {
  const { chat, received, page, history, connect, entry } = cuttable();
  const first = connect();
  const sending = chat.send(cutMain, { to: 'agent', name: 'plan' }, 'hello', { working: [] });
  first.cut();
  await settle();
  page.messages = [entry(received[0]!)];
  connect();
  expect(await sending).toBe(false);
  expect(history).toHaveBeenCalledWith({ session: 's', agent: 'plan', limit: HISTORY_CHUNK });
});

test('a send cut before delivery fails, after the reads a starting runner needs', async () => {
  vi.useFakeTimers();
  try {
    const { chat, history, connect } = cuttable();
    const first = connect();
    const sending = cutSend(chat);
    first.cut();
    await settle();
    connect();
    await vi.advanceTimersByTimeAsync(CHECK_RETRY_MS * CHECK_READS);
    expect(await sending).toBe(true);
    expect(history).toHaveBeenCalledTimes(CHECK_READS);
    expect(Object.values(chat.checks)).toMatchObject([{ state: 'missing' }]);
    void cutSend(chat, 'again');
    expect(chat.checks).toEqual({});
  } finally {
    vi.useRealTimers();
  }
});

test('a message recorded late, or told by an event, is sent', async () => {
  vi.useFakeTimers();
  try {
    for (const how of ['record', 'event']) {
      const { chat, received, page, connect, entry } = cuttable();
      const first = connect();
      const sending = cutSend(chat);
      first.cut();
      await settle();
      const second = connect();
      await settle();
      if (how === 'record') page.messages = [entry(received[0]!)];
      else {
        const { id: messageId, text } = received[0]!;
        second.emit('chat.message', { session: 's', messageId, role: 'user', text });
      }
      await vi.advanceTimersByTimeAsync(CHECK_RETRY_MS);
      expect(await sending).toBe(false);
    }
  } finally {
    vi.useRealTimers();
  }
});

test('a second cut during the check starts it again on the next connection', async () => {
  const { chat, received, page, history, connect, entry } = cuttable();
  const first = connect();
  const sending = cutSend(chat);
  first.cut();
  await settle();
  history.mockImplementationOnce(() => new Promise(() => {}));
  const second = connect();
  await settle();
  second.cut();
  await settle();
  expect(Object.values(chat.checks)).toMatchObject([{ state: 'checking' }]);
  page.messages = [entry(received[0]!)];
  connect();
  expect(await sending).toBe(false);
});

test('a check refused by a closing socket waits for the next connection', async () => {
  const { chat, received, page, history, connect, entry } = cuttable();
  const first = connect();
  const sending = cutSend(chat);
  first.cut();
  await settle();
  history.mockRejectedValueOnce(
    new ProtocolError(ERROR_CODES.SERVER_UNAVAILABLE, 'Connection closed'),
  );
  connect();
  await settle();
  expect(Object.values(chat.checks)).toMatchObject([{ state: 'checking' }]);
  page.messages = [entry(received[0]!)];
  connect();
  expect(await sending).toBe(false);
});

test('a check that cannot tell says the message may have been sent', async () => {
  vi.useFakeTimers();
  try {
    for (const why of ['refused', 'merged', 'no server']) {
      const { chat, page, history, connect, entry } = cuttable();
      const first = connect();
      const sending = cutSend(chat);
      first.cut();
      await settle();
      if (why === 'refused') history.mockRejectedValue(new Error('unreadable'));
      if (why === 'merged') page.messages = [entry({ id: 'last', text: 'hello\nand more' })];
      if (why !== 'no server') connect();
      await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS);
      expect(await sending).toBe(true);
      expect(Object.values(chat.checks)).toMatchObject([{ state: 'unknown' }]);
      await chat.keepUnsent(cutMain, { text: '@main hello', images: [] });
      expect(chat.thread(cutMain).items.at(-1)).toMatchObject({
        text: 'Maybe not sent, kept in the drafts: @main hello',
      });
    }
  } finally {
    vi.useRealTimers();
  }
});

test('a refusal of the server, or a connection already lost, fails at once', async () => {
  const { chat, connect } = cuttable();
  connect().cut();
  expect(await cutSend(chat)).toBe(true);
  chat.attach({
    isClosed: false,
    on: () => () => {},
    request: () => Promise.reject(new Error('refused')),
  } as unknown as Client);
  expect(await cutSend(chat)).toBe(true);
  expect(chat.checks).toEqual({});
  expect(chat.thread(cutMain).items.at(-1)).toMatchObject({ kind: 'notice', text: 'refused' });
});

test('what a runner writes and runs is gone once its turn ends, or after a reconnect', async () => {
  const listeners = new Map<string, (payload: unknown) => void>();
  const client = {
    on(event: string, listener: (payload: unknown) => void) {
      listeners.set(event, listener);
      return () => {};
    },
    request: () => Promise.resolve({ messages: [] }),
  } as unknown as Client;
  const chat = createChat();
  chat.attach(client);
  const emit = (event: string, payload: Record<string, unknown>) =>
    listeners.get(event)!({ session: 's1', ...payload });
  const main = chat.thread({ session: 's1', agent: null });
  const agent = chat.thread({ session: 's1', agent: 'a' });
  const discussion = chat.thread({ session: 's1', agent: 'a', thread: 3 });
  const begin = (from: Record<string, unknown> = {}) => {
    emit('chat.progress', { ...from, doing: 'thinking' });
    emit('chat.tool', {
      ...from,
      id: `c-${Object.keys(from).length}`,
      name: 'Bash',
      line: 'runs `ls`',
      category: 'run',
      target: 'ls',
      raw: {},
      status: 'started',
    });
  };

  emit('chat.progress', { agent: 'a', thread: 3, doing: 'writing' });
  expect(currentStep(discussion)?.text).toBe('Writing the answer');
  expect(currentStep(agent)).toBeNull();

  // A turn done, failed or stopped ends the same way.
  begin();
  emit('turn.changed', { turn: null });
  expect(currentStep(main)).toBeNull();

  begin({ agent: 'a' });
  emit('agent.status', { agent: 'a', activity: 'idle' });
  expect(currentStep(agent)).toBeNull();

  emit('chat.progress', { doing: 'thinking' });
  chat.attach(client);
  expect(currentStep(main)).toBeNull();

  const asked = chat.thread({ session: 's2', agent: null });
  const call = { session: 's2', id: 'c9', name: 'Bash', line: 'runs `ls`', category: 'run' };
  emit('chat.tool', { ...call, raw: {}, status: 'started' });
  emit('permission.requested', { session: 's2', id: 'p1', toolCallId: 'c9' });
  expect(currentStep(asked)?.since).toBeUndefined();
  emit('permission.resolved', { session: 's2', id: 'p1', decision: 'allow' });
  expect(currentStep(asked)?.since).toEqual(expect.any(Number));
});

test('the group line keeps its running call while the row says something else', async () => {
  const thread = newThread('full');
  const running = {
    type: 'tool',
    session: 's1',
    id: 'c1',
    name: 'Bash',
    line: 'runs `ls`',
    category: 'run',
    target: 'ls',
    raw: {},
    status: 'started',
  } as const;
  applyEvent(thread, running);
  applyEvent(thread, { ...running, id: 'c2' });
  const permission = { id: 'p1', tool: 'Bash', line: 'runs `ls`', toolCallId: 'c1' };
  const render = (props: { permissions?: unknown[]; compacting?: boolean }) =>
    renderToString(
      createSSRApp(ThreadPane, {
        desk: createDesk(mockPlatform()),
        chat: createChat(),
        target: { session: 's1', agent: null },
        thread,
        targetName: 'cache',
        agent: false,
        interactive: true,
        served: true,
        running: true,
        permissions: [],
        compacting: false,
        ...props,
      }),
    );

  const named = await render({});
  expect(named).toContain('2 calls');
  expect(named).not.toMatch(/2 calls running/i);
  expect(named).toContain('aria-live="off"');

  expect(await render({ compacting: true })).toMatch(/2 calls running/i);
  const asked = await render({ permissions: [permission] });
  expect(asked).toContain('data-testid="tool-group-running"');
  expect(asked).not.toContain('aria-live="off"');
});
