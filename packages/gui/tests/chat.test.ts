import { expect, test } from 'vite-plus/test';
import { memoryTransportPair } from '@rucher/protocol';
import { contextOf } from '../src/chat/activity.ts';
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
    openInEditor: () => Promise.resolve(),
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
  expect(thread.items.map((item) => item.kind === 'message' && item.text)).toEqual([
    'Add a Redis client to shop-api',
    'Done: client in src/cache.ts.',
  ]);

  await chat.send(main, { to: 'main' }, 'add a test', { working: [] });
  await until(
    () =>
      thread.items.length === 7 &&
      pupitre.state.snapshot!.runners[0]!.activity === 'idle' &&
      pupitre.state.snapshot!.workspaces[0]!.sessions[0]!.turn === null,
  );
  const [, , context, sent, reasoning, tools, reply] = thread.items;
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
  await chat.send(main, route.target, route.text, { working: [agent!.name] });
  await until(
    () =>
      thread.items.some(replied('look again')) &&
      pupitre.state.activities[`${session}/${agent!.name}`] === 'idle',
  );
  expect(chat.thread(main).items.at(-1)).toMatchObject({ text: `@${agent!.name} look again` });

  const all = routeInput('@all stop and report', agent!.name, [agent!.name]);
  await chat.send(target, all.target, all.text, { working: [agent!.name] });
  await until(
    () =>
      thread.items.some(replied('stop and report')) &&
      chat.thread(main).items.some(replied('stop and report')),
  );
  expect(routeInput('go on', agent!.name, [agent!.name]).target).toEqual({
    to: 'agent',
    name: agent!.name,
  });
});
