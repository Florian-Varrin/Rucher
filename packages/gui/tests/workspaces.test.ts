import { createSSRApp, nextTick, reactive } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test, vi } from 'vite-plus/test';
import { createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import { createPupitre, type Pupitre } from '../src/pupitre/store.ts';
import type { Platform } from '../src/platform/index.ts';
import { createWorkspaces } from '../src/workspaces/store.ts';
import WorkspaceTabs from '../src/workspaces/WorkspaceTabs.vue';

const DOCS = '7a1d3c52-0e44-4b8f-a6c9-2f5b9d10e7a3';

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

function mockPlatform(calls: string[] = []): Platform {
  return {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server);
      const send = client.send.bind(client);
      client.send = (line) => {
        const method = (JSON.parse(line) as { method?: string }).method;
        if (method) calls.push(method);
        return send(line);
      };
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
    editText: () => Promise.resolve(null),
    pickFile: () => Promise.resolve(null),
  };
}

async function setup(storage = memoryStorage(), calls: string[] = []) {
  const pupitre: Pupitre = createPupitre(mockPlatform(calls));
  await pupitre.start();
  const workspaces = createWorkspaces(pupitre, storage);
  await workspaces.refresh();
  await nextTick();
  return { pupitre, workspaces, storage };
}

test('the first run opens the workspace of the first session', async () => {
  const { workspaces, pupitre } = await setup();
  expect(workspaces.known.value).toEqual(['shop', 'shop-docs']);
  expect(workspaces.opened.value).toEqual(['shop']);
  expect(workspaces.active.value).toBe('shop');
  pupitre.stop();
});

test('open, activate and close keep to the opened tabs, and a close deletes nothing', async () => {
  const { workspaces, pupitre } = await setup();
  const before = pupitre.state.sessions.length;
  workspaces.open('shop-docs');
  workspaces.activate('shop-docs');
  expect(workspaces.opened.value).toEqual(['shop', 'shop-docs']);
  workspaces.activate('nowhere');
  expect(workspaces.active.value).toBe('shop-docs');
  workspaces.close('shop-docs');
  expect(workspaces.active.value).toBe('shop');
  workspaces.close('shop');
  expect(workspaces.opened.value).toEqual([]);
  expect(workspaces.active.value).toBeNull();
  expect(pupitre.state.sessions).toHaveLength(before);
  pupitre.stop();
});

test('closing the active tab activates its neighbour', async () => {
  const { workspaces, pupitre } = await setup();
  workspaces.open('shop-docs');
  workspaces.activate('shop');
  workspaces.close('shop');
  expect(workspaces.active.value).toBe('shop-docs');
  pupitre.stop();
});

test('cycling moves through the open tabs and wraps around', async () => {
  const { workspaces, pupitre } = await setup();
  workspaces.cycle(1);
  expect(workspaces.active.value).toBe('shop');
  workspaces.open('shop-docs');
  workspaces.cycle(1);
  expect(workspaces.active.value).toBe('shop-docs');
  workspaces.cycle(1);
  expect(workspaces.active.value).toBe('shop');
  workspaces.cycle(-1);
  expect(workspaces.active.value).toBe('shop-docs');
  pupitre.stop();
});

test('the open tabs, the active one and the selections survive a restart', async () => {
  const storage = memoryStorage();
  const first = await setup(storage);
  first.workspaces.open('shop-docs');
  first.workspaces.activate('shop-docs');
  first.workspaces.remember('shop-docs', { session: DOCS, agent: 'docs-plan' });
  await nextTick();
  first.pupitre.stop();

  const second = await setup(storage);
  expect(second.workspaces.opened.value).toEqual(['shop', 'shop-docs']);
  expect(second.workspaces.active.value).toBe('shop-docs');
  expect(second.workspaces.selection('shop-docs')).toEqual({ session: DOCS, agent: 'docs-plan' });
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
      open: ['gone', 'shop-docs'],
      active: 'gone',
      selected: { gone: { session: 'x', agent: null } },
    }),
  });
  const { workspaces, pupitre } = await setup(storage);
  expect(workspaces.opened.value).toEqual(['shop-docs']);
  expect(workspaces.active.value).toBe('shop-docs');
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
  workspaces.reveal({ session: DOCS, agent: 'docs-plan' });
  expect(workspaces.opened.value).toEqual(['shop', 'shop-docs']);
  expect(workspaces.active.value).toBe('shop-docs');
  expect(pupitre.state.selected).toEqual({ session: DOCS, agent: 'docs-plan' });
  expect(workspaces.selection('shop-docs')).toEqual({ session: DOCS, agent: 'docs-plan' });
  pupitre.stop();
});

test('the badge counts the waiting agents and the pending permissions of a workspace', async () => {
  const { workspaces, pupitre } = await setup();
  expect(workspaces.badge('shop-docs')).toBe(1);
  expect(workspaces.badge('shop')).toBe(7);
  expect(workspaces.badge('nowhere')).toBe(0);
  await pupitre.resolvePermission('perm-3', 'allow');
  expect(workspaces.badge('shop')).toBe(6);
  pupitre.stop();
});

test('the tabs show each open workspace with its badge and a close button', async () => {
  const { workspaces, pupitre } = await setup();
  workspaces.open('shop-docs');
  const html = await renderToString(createSSRApp(WorkspaceTabs, { workspaces }));
  expect(html).toContain('data-testid="workspace-tab-shop"');
  expect(html).toContain('data-testid="workspace-tab-shop-docs"');
  expect(html).toContain('data-testid="workspace-close-shop-docs"');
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
  expect(workspaces.map((item) => item.name)).toEqual(['shop', 'shop-docs']);
  const { sessions } = await client.request('session.list', { workspace: 'shop-docs' });
  expect(sessions.map((item) => item.id)).toEqual([DOCS]);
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

test('switching tabs moves the selection to the tab and brings back what it last selected', async () => {
  const { workspaces, pupitre } = await setup();
  const shop = pupitre.state.selected!;
  workspaces.open('shop-docs');
  workspaces.activate('shop-docs');
  await nextTick();
  expect(pupitre.state.selected).toEqual({ session: DOCS, agent: null });
  pupitre.select({ session: DOCS, agent: 'docs-plan' });
  await nextTick();
  workspaces.activate('shop');
  await nextTick();
  expect(pupitre.state.selected).toEqual(shop);
  workspaces.activate('shop-docs');
  await nextTick();
  expect(pupitre.state.selected).toEqual({ session: DOCS, agent: 'docs-plan' });
  pupitre.stop();
});

test('following a tab never resumes a session, whatever the remembered or first session is', async () => {
  const calls: string[] = [];
  const { workspaces, pupitre } = await setup(memoryStorage(), calls);
  const shop = pupitre.state.selected!.session;
  workspaces.open('shop-docs');
  workspaces.activate('shop-docs');
  workspaces.remember('shop-docs', { session: DOCS, agent: 'docs-plan' });
  await nextTick();
  for (const session of [DOCS, shop]) await pupitre.closeSession(session);
  await vi.waitFor(() => {
    const detached = pupitre.state.sessions.filter((item) => [DOCS, shop].includes(item.id));
    expect(detached).toHaveLength(2);
    expect(detached.every((item) => item.attachedTo == null)).toBe(true);
  });
  calls.length = 0;
  workspaces.close('shop-docs');
  workspaces.open('shop-docs');
  workspaces.activate('shop-docs');
  workspaces.activate('shop');
  workspaces.activate('shop-docs');
  await nextTick();
  expect(workspaces.selection('shop-docs')).toEqual({ session: DOCS, agent: 'docs-plan' });
  expect(pupitre.state.selected).toEqual({ session: DOCS, agent: 'docs-plan' });
  workspaces.state.selected = {};
  workspaces.activate('shop');
  await nextTick();
  workspaces.activate('shop-docs');
  await nextTick();
  expect(pupitre.state.selected).toEqual({ session: DOCS, agent: null });
  expect(calls.filter((method) => method.startsWith('session.resume'))).toEqual([]);
  expect(
    calls.filter((method) => !method.endsWith('.list') && method !== 'state.snapshot'),
  ).toEqual([]);
  pupitre.stop();
});

test('an archived session selected in the active tab stays selected and is remembered', async () => {
  const { workspaces, pupitre } = await setup();
  const archived = '00000000-0000-4000-8000-0000000000aa';
  pupitre.state.sessions.push({
    ...pupitre.state.sessions[0]!,
    id: archived,
    status: 'archived',
    attachedTo: null,
  });
  pupitre.state.selected = { session: archived, agent: null };
  await nextTick();
  expect(workspaces.selection('shop')).toEqual({ session: archived, agent: null });
  pupitre.state.sessions.push({ ...pupitre.state.sessions[0]!, id: 'other-1', status: 'idle' });
  await nextTick();
  expect(pupitre.state.selected).toEqual({ session: archived, agent: null });
  pupitre.stop();
});
