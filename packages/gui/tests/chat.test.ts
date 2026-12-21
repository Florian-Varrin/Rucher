import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  type Client,
  type EventName,
  memoryTransportPair,
  type MethodResult,
  type Transport,
} from '@rucher/protocol';
import { contextOf } from '../src/chat/activity.ts';
import ChatView from '../src/chat/Chat.vue';
import { createLauncher } from '../src/launch/store.ts';
import { createReferences } from '../src/references/store.ts';
import { markdownBlocks, markdownSpans } from '../src/report/markdown.ts';
import { routeInput } from '../src/chat/route.ts';
import { createChat, FOLLOW_MS } from '../src/chat/store.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { contextGauge, statusLine } from '../src/desk/context.ts';
import { createDesk } from '../src/desk/store.ts';
import { treeOf } from '../src/tree/tree.ts';

function mockPlatform(): Platform {
  return {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server, undefined, 1);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
    editText: () => Promise.resolve(null),
    pickFile: () => Promise.resolve(null),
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
  expect(
    thread.items.map((item) => item.kind !== 'tools' && item.kind !== 'context' && item.text),
  ).toEqual([
    'Add a Redis client to shop-api',
    'Done: client in src/cache.ts.',
    'Agent cache-tests finished',
  ]);
  expect(thread.items[2]).toMatchObject({ kind: 'event' });

  await chat.send(main, { to: 'main' }, 'add a test', { working: [] });
  await until(
    () =>
      thread.items.length === 8 &&
      desk.state.snapshot!.runners[0]!.activity === 'idle' &&
      desk.state.snapshot!.workspaces[0]!.sessions[0]!.turn === null,
  );
  const [, , , context, sent, reasoning, tools, reply] = thread.items;
  expect(context).toMatchObject({ kind: 'context', via: 'prompt' });
  expect(sent).toMatchObject({ role: 'user', text: 'add a test' });
  expect(reasoning).toMatchObject({ reasoning: { durationMs: 2400 }, text: '' });
  expect(tools?.kind === 'tools' && tools.tools.map((call) => [call.name, call.status])).toEqual([
    ['Read', 'done'],
    ['Bash', 'failed'],
  ]);
  expect(reply).toMatchObject({ text: 'Mocked reply to: add a test', streaming: false });
  expect(contextOf(desk.state, session, null)).toMatchObject({
    tokens: 240_000,
    compactAt: 367_000,
    compactSuggested: false,
  });
});

test('assistant markdown is escaped and keeps a small subset', () => {
  expect(markdownBlocks('**bold** <script>')).toEqual([
    { type: 'text', text: '**bold** <script>' },
  ]);
  expect(markdownSpans('**bold** <script>')).toEqual([
    { type: 'strong', text: 'bold' },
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
    warning: 'compaction suggested: /compact',
  });
  expect(contextGauge(gauge, false).warning).toBeNull();
  expect(
    contextGauge({ tokens: 90_000, autoCompact: false, compactSuggested: false }, true),
  ).toEqual({ text: 'ctx 90k', warning: null });
});

test('the status line joins the model, the context against its total and the effort', () => {
  const gauge = { tokens: 100_000, window: 1_000_000, autoCompact: false, compactSuggested: false };
  expect(statusLine({ model: 'claude-opus-4-20250514', effort: 'high', gauge })).toBe(
    'opus-4 · ctx 100k/1.0M (10%) · effort high',
  );
  expect(statusLine({ gauge: { ...gauge, window: undefined, compactAt: 200_000 } })).toBe(
    'ctx 100k/200k (50%)',
  );
  expect(statusLine({ model: 'opus', gauge: { ...gauge, window: undefined } })).toBe(
    'opus · ctx 100k',
  );
  expect(statusLine({ effort: 'low' })).toBe('effort low');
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

test('/agent opens a launch instead of sending the line', () => {
  expect(routeInput('/agent cache add a cache', null, [], ['implement'])).toEqual({
    type: 'agent',
    name: 'cache',
    instructions: 'add a cache',
  });
  expect(routeInput('/agent', null, [], ['implement'])).toEqual({
    type: 'incomplete',
    command: 'agent',
    missing: 'name',
  });
  expect(routeInput('/agent implement cache', null, [], ['implement'])).toMatchObject({
    type: 'incomplete',
    kind: 'implement',
    name: 'cache',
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
    [{ id: 'h1', role: 'user', text: 'go', at: null }],
    [
      { id: 'h1', role: 'user', text: 'go', at: null },
      { id: 'h2', role: 'user', text: 'Agent cache-tests finished', at: null, kind: 'event' },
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
    { id: 'h1', role: 'user', text: 'hello', at: null },
  ];
  const { client, emit, reads } = transcriptClient(messages);
  const chat = createChat();
  chat.attach(client);
  const target = { session: 'term', agent: null };
  await chat.open(target);
  chat.follow(target);
  const thread = chat.thread(target);

  messages.push({ id: 'h2', role: 'assistant', text: 'hi', at: null });
  await vi.advanceTimersByTimeAsync(FOLLOW_MS);
  await settle();
  expect(thread.items.map((item) => item.id)).toEqual(['h1', 'h2']);

  messages.push({ id: 'h3', role: 'user', text: 'more', at: null });
  const change = { seq: 9, at: '', workspace: 'w', id: 'term', op: 'update', payload: null };
  emit('changes', { changes: [{ ...change, session: 'other', entity: 'session' }] });
  await settle();
  expect(thread.items).toHaveLength(2);
  emit('changes', { changes: [{ ...change, session: 'term', entity: 'session' }] });
  await settle();
  expect(thread.items.map((item) => item.id)).toEqual(['h1', 'h2', 'h3']);

  messages.push({ id: 'h4', role: 'assistant', text: 'done', at: null });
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

test('vim motions are off until the composer toggle turns them on', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = treeOf(desk.state)[0]!.sessions.find((item) => item.served)!;
  desk.select({ session: session.id, agent: null });
  const html = await renderToString(
    createSSRApp(ChatView, {
      desk,
      chat: createChat(),
      launcher: createLauncher(),
      references: createReferences(),
    }),
  );
  desk.stop();
  expect(html).toMatch(
    /data-testid="vim-toggle"[^>]*aria-pressed="false"|aria-pressed="false"[^>]*data-testid="vim-toggle"/,
  );
  expect(html).not.toContain('data-testid="vim-mode"');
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
