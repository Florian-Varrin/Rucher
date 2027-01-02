// @vitest-environment happy-dom
import { encodeLine, memoryTransportPair, type Transport } from '@rucher/protocol';
import { createApp, h, nextTick } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { LONG } from '../../system/tests/patience.ts';
import { createChat } from '../src/chat/store.ts';
import { createDesk } from '../src/desk/store.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import Tree from '../src/tree/Tree.vue';
import { groupSessions, treeOf } from '../src/tree/tree.ts';

interface Held {
  pass: () => void;
  refuse: () => void;
}

// The mock server, which keeps back the requests of the methods named in `holding`.
async function app() {
  const holding = new Set<string>();
  const held: Held[] = [];
  const platform: Platform = {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      const gated: Transport = {
        send: (line) => server.send(line),
        onClose: (listener) => server.onClose(listener),
        close: () => server.close(),
        onLine: (listener) =>
          server.onLine((line) => {
            const { id, method } = JSON.parse(line) as { id: number; method: string };
            if (!holding.has(method)) return listener(line);
            held.push({
              pass: () => listener(line),
              refuse: () =>
                void server.send(
                  encodeLine({
                    jsonrpc: '2.0',
                    id,
                    error: { code: -32000, message: 'Refused' },
                  } as never),
                ),
            });
          }),
      };
      serveMock(gated);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
  };
  const desk = createDesk(platform, { storage: undefined });
  await desk.start();
  const element = document.createElement('div');
  document.body.append(element);
  const view = createApp({
    render: () => h(Tree, { desk, chat: createChat(), workspace: 'shop' }),
  });
  view.mount(element);
  cleanups.push(() => {
    view.unmount();
    element.remove();
    desk.stop();
  });
  await nextTick();
  const sessions = () => treeOf(desk.state).find((item) => item.name === 'shop')!.sessions;
  const session = (name: string) => sessions().find((item) => item.name === name)!;
  const row = (name: string) =>
    element.querySelector<HTMLElement>(`[data-testid="tree-session-${name}"]`);
  const next = async (): Promise<Held> => {
    await vi.waitFor(() => expect(held.length).toBeGreaterThan(0), LONG);
    return held.shift()!;
  };
  return { desk, session, sessions, row, holding, next };
}

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

test('a pin and a name show at once, and a refusal takes them back', async () => {
  const { desk, session, row, holding, next } = await app();
  holding.add('session.pin').add('session.rename');
  const { id } = session('cache');

  const pinned = desk.pinSession(id).catch((error: Error) => error.message);
  await nextTick();
  expect(session('cache').pinned).toBe(true);
  expect(row('cache')!.querySelector('[data-testid="tree-pinned"]')).not.toBeNull();
  (await next()).refuse();
  expect(await pinned).toBe('Refused');
  expect(session('cache').pinned).toBe(false);

  const renamed = desk.renameSession(id, 'basket').catch((error: Error) => error.message);
  await nextTick();
  expect(row('basket')).not.toBeNull();
  (await next()).refuse();
  expect(await renamed).toBe('Refused');
  await nextTick();
  expect(row('cache')).not.toBeNull();
});

test('Done marks the row, and the group waits for the server', async () => {
  const { desk, session, row, holding, next } = await app();
  holding.add('session.done');
  const { id } = session('old-search');
  await desk.resumeSession(id);
  await vi.waitFor(() => expect(session('old-search').age).toBe('recent'), LONG);
  await nextTick();
  const done = desk.doneSession(id);
  await nextTick();
  expect(row('old-search')!.textContent).toContain('Done');
  expect(session('old-search').age).toBe('recent');
  (await next()).pass();
  await done;
  await vi.waitFor(() => expect(session('old-search').age).toBe('past'), LONG);
  expect(session('old-search').saying).toBeUndefined();
});

test('Hide takes the row out and selects its neighbour, back if refused', async () => {
  const { desk, session, sessions, row, holding, next } = await app();
  holding.add('session.hide');
  const { id } = session('cache');
  desk.select({ session: id, agent: null });
  await nextTick();
  const hidden = desk.hideSession(id).catch((error: Error) => error.message);
  await nextTick();
  expect(desk.state.selected?.session).not.toBe(id);
  expect(row('cache')).toBeNull();
  const grouped = groupSessions(sessions(), '', desk.state.selected?.session ?? null);
  expect(grouped.dormant.map((item) => item.id)).not.toContain(id);
  (await next()).refuse();
  expect(await hidden).toBe('Refused');
  await nextTick();
  expect(desk.state.selected?.session).toBe(id);
  expect(row('cache')).not.toBeNull();
});
