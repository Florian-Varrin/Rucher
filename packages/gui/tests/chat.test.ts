import { expect, test } from 'vite-plus/test';
import { type Client, memoryTransportPair } from '@rucher/protocol';
import { contextOf } from '../src/chat/activity.ts';
import { markdownBlocks, markdownSpans } from '../src/report/markdown.ts';
import { routeInput } from '../src/chat/route.ts';
import { createChat } from '../src/chat/store.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { contextGauge } from '../src/pupitre/context.ts';
import { createPupitre } from '../src/pupitre/store.ts';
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
  const pupitre = createPupitre(mockPlatform(), { attach: chat.attach });
  await pupitre.start();
  const session = pupitre.state.selected!.session;
  expect(treeOf(pupitre.state)[0]!.sessions.map((item) => [item.name, item.served])).toEqual([
    ['cache', true],
  ]);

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
      pupitre.state.snapshot!.runners[0]!.activity === 'idle' &&
      pupitre.state.snapshot!.workspaces[0]!.sessions[0]!.turn === null,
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
  expect(contextOf(pupitre.state, session, null)).toMatchObject({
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

test("an agent's thread streams apart from the main's, and @all reaches both", async () => {
  const chat = createChat();
  const pupitre = createPupitre(mockPlatform(), { attach: chat.attach });
  await pupitre.start();
  const session = pupitre.state.selected!.session;
  const [agent] = treeOf(pupitre.state)[0]!.sessions[0]!.view!.agents;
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
      pupitre.state.activities[`${session}/${agent!.name}`] === 'idle',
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
  expect(routeInput('/agent', null, [], ['implement'])).toMatchObject({ type: 'incomplete' });
});

test('vim enters normal mode with Ctrl+[ and leaves Esc alone while inserting', async () => {
  const { vimKey } = await import('../src/chat/vim.ts');
  const field = { value: 'ab', selectionStart: 1, setSelectionRange() {}, dispatchEvent() {} };
  const state = { insert: true };
  const key = (init: KeyboardEventInit) =>
    ({
      preventDefault() {},
      isComposing: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      ...init,
    }) as KeyboardEvent;
  expect(vimKey(key({ key: 'Escape' }), field as unknown as HTMLTextAreaElement, state)).toBe(
    false,
  );
  expect(state.insert).toBe(true);
  expect(
    vimKey(key({ key: '[', ctrlKey: true }), field as unknown as HTMLTextAreaElement, state),
  ).toBe(true);
  expect(state.insert).toBe(false);
  state.insert = true;
  expect(
    vimKey(
      key({ key: 'Dead', code: 'BracketLeft', ctrlKey: true }),
      field as unknown as HTMLTextAreaElement,
      state,
    ),
  ).toBe(true);
  expect(state.insert).toBe(false);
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
