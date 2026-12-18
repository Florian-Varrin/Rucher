import { expect, test } from 'vite-plus/test';
import { memoryTransportPair } from '@rucher/protocol';
import { createChat } from '../src/chat/store.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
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
  for (let attempt = 0; attempt < 200; attempt++) {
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

  await chat.open(session);
  const thread = chat.thread(session);
  expect(thread.items.map((item) => item.kind === 'message' && item.text)).toEqual([
    'Add a Redis client to shop-api',
    'Done: client in src/cache.ts.',
  ]);

  await chat.send(session, 'add a test');
  await until(
    () =>
      thread.items.length === 6 &&
      pupitre.state.snapshot!.runners[0]!.activity === 'idle' &&
      pupitre.state.snapshot!.workspaces[0]!.sessions[0]!.turn === null,
  );
  const [, , sent, reasoning, tools, reply] = thread.items;
  expect(sent).toMatchObject({ role: 'user', text: 'add a test' });
  expect(reasoning).toMatchObject({ reasoning: { durationMs: 2400 }, text: '' });
  expect(tools?.kind === 'tools' && tools.tools.map((call) => [call.name, call.status])).toEqual([
    ['Read', 'done'],
    ['Bash', 'failed'],
  ]);
  expect(reply).toMatchObject({ text: 'Mocked reply to: add a test', streaming: false });
});
