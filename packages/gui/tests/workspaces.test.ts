import { createSSRApp, nextTick, reactive } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test } from 'vite-plus/test';
import { createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import { createPupitre, type Pupitre } from '../src/pupitre/store.ts';
import type { Platform } from '../src/platform/index.ts';
import { createWorkspaces } from '../src/workspaces/store.ts';
import WorkspaceTabs from '../src/workspaces/WorkspaceTabs.vue';

const CRAFT = '7a1d3c52-0e44-4b8f-a6c9-2f5b9d10e7a3';

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(initial));
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, value),
  };
}

function mockPlatform(): Platform {
  return {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
    editText: () => Promise.resolve(null),
    pickFile: () => Promise.resolve(null),
  };
}

async function setup(storage = memoryStorage()) {
  const pupitre: Pupitre = createPupitre(mockPlatform());
  await pupitre.start();
  const workspaces = createWorkspaces(pupitre, storage);
  await workspaces.refresh();
  await nextTick();
  return { pupitre, workspaces, storage };
}

test('the first run opens the workspace of the first session', async () => {
  const { workspaces, pupitre } = await setup();
  expect(workspaces.known.value).toEqual(['shop', 'craft']);
  expect(workspaces.opened.value).toEqual(['shop']);
  expect(workspaces.active.value).toBe('shop');
  pupitre.stop();
});

test('open, activate and close keep to the opened tabs, and a close deletes nothing', async () => {
  const { workspaces, pupitre } = await setup();
  const before = pupitre.state.sessions.length;
  workspaces.open('craft');
  workspaces.activate('craft');
  expect(workspaces.opened.value).toEqual(['shop', 'craft']);
  workspaces.activate('nowhere');
  expect(workspaces.active.value).toBe('craft');
  workspaces.close('craft');
  expect(workspaces.active.value).toBe('shop');
  workspaces.close('shop');
  expect(workspaces.opened.value).toEqual([]);
  expect(workspaces.active.value).toBeNull();
  expect(pupitre.state.sessions).toHaveLength(before);
  pupitre.stop();
});

test('closing the active tab activates its neighbour', async () => {
  const { workspaces, pupitre } = await setup();
  workspaces.open('craft');
  workspaces.activate('shop');
  workspaces.close('shop');
  expect(workspaces.active.value).toBe('craft');
  pupitre.stop();
});

test('the open tabs, the active one and the selections survive a restart', async () => {
  const storage = memoryStorage();
  const first = await setup(storage);
  first.workspaces.open('craft');
  first.workspaces.activate('craft');
  first.workspaces.remember('craft', { session: CRAFT, agent: 'lsp-plan' });
  await nextTick();
  first.pupitre.stop();

  const second = await setup(storage);
  expect(second.workspaces.opened.value).toEqual(['shop', 'craft']);
  expect(second.workspaces.active.value).toBe('craft');
  expect(second.workspaces.selection('craft')).toEqual({ session: CRAFT, agent: 'lsp-plan' });
  second.pupitre.stop();
});

test('closing every tab stays closed after a restart', async () => {
  const storage = memoryStorage();
  const first = await setup(storage);
  first.workspaces.close('shop');
  await nextTick();
  first.pupitre.stop();
  const second = await setup(storage);
  expect(second.workspaces.opened.value).toEqual([]);
  second.pupitre.stop();
});

test('a workspace that is no longer known is dropped', async () => {
  const storage = memoryStorage({
    'rucher.gui.workspaces': JSON.stringify({
      open: ['gone', 'craft'],
      active: 'gone',
      selected: { gone: { session: 'x', agent: null } },
    }),
  });
  const { workspaces, pupitre } = await setup(storage);
  expect(workspaces.opened.value).toEqual(['craft']);
  expect(workspaces.active.value).toBe('craft');
  expect(workspaces.selection('gone')).toBeNull();
  pupitre.stop();
});

test('a broken stored value falls back to the first run', async () => {
  const { workspaces, pupitre } = await setup(memoryStorage({ 'rucher.gui.workspaces': '{' }));
  expect(workspaces.opened.value).toEqual(['shop']);
  pupitre.stop();
});

test('revealing a target opens its workspace, activates it and selects the target', async () => {
  const { workspaces, pupitre } = await setup();
  workspaces.reveal({ session: CRAFT, agent: 'lsp-plan' });
  expect(workspaces.opened.value).toEqual(['shop', 'craft']);
  expect(workspaces.active.value).toBe('craft');
  expect(pupitre.state.selected).toEqual({ session: CRAFT, agent: 'lsp-plan' });
  expect(workspaces.selection('craft')).toEqual({ session: CRAFT, agent: 'lsp-plan' });
  pupitre.stop();
});

test('the badge counts the waiting agents and the pending permissions of a workspace', async () => {
  const { workspaces, pupitre } = await setup();
  expect(workspaces.badge('craft')).toBe(1);
  expect(workspaces.badge('shop')).toBe(7);
  expect(workspaces.badge('nowhere')).toBe(0);
  await pupitre.resolvePermission('perm-3', 'allow');
  expect(workspaces.badge('shop')).toBe(6);
  pupitre.stop();
});

test('the tabs show each open workspace with its badge and a close button', async () => {
  const { workspaces, pupitre } = await setup();
  workspaces.open('craft');
  const html = await renderToString(createSSRApp(WorkspaceTabs, { workspaces }));
  expect(html).toContain('data-testid="workspace-tab-shop"');
  expect(html).toContain('data-testid="workspace-tab-craft"');
  expect(html).toContain('data-testid="workspace-close-craft"');
  expect(html).toMatch(/1 !/);
  expect(html).toContain('aria-selected="true"');
  pupitre.stop();
});

test('the server answers workspace.list with the second workspace', async () => {
  const [clientSide, serverSide] = memoryTransportPair();
  serveMock(serverSide);
  const client = createClient(clientSide);
  await handshake(client, { name: 'test' });
  const { workspaces } = await client.request('workspace.list', {});
  expect(workspaces.map((item) => item.name)).toEqual(['shop', 'craft']);
  const { sessions } = await client.request('session.list', { workspace: 'craft' });
  expect(sessions.map((item) => item.id)).toEqual([CRAFT]);
});

test('a refresh asked while another is pending never lets the older answer win', async () => {
  const pending: Array<(names: string[]) => void> = [];
  const fake = {
    state: reactive({ connection: 'closed', snapshot: null, sessions: [] }),
    request: () =>
      new Promise((resolve) => {
        pending.push((names) => resolve({ workspaces: names.map((name) => ({ name })) }));
      }),
    select: () => {},
  };
  const workspaces = createWorkspaces(fake as unknown as Pupitre, memoryStorage());
  const first = workspaces.refresh();
  const second = workspaces.refresh();
  expect(pending).toHaveLength(1);
  pending[0]!(['old']);
  await nextTick();
  await Promise.resolve();
  expect(pending).toHaveLength(2);
  pending[1]!(['new']);
  await Promise.all([first, second]);
  expect(workspaces.state.listed).toEqual(['new']);
});
