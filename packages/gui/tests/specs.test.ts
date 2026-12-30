import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import {
  createClient,
  handshake,
  memoryTransportPair,
  type SpecFolderView,
} from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import { COMMANDS, listed } from '../src/shell/commands.ts';
import { createSpecs } from '../src/specs/store.ts';
import { host } from './command-host.ts';
import { createLayout } from '../src/layout/layout.ts';
import { noStorage } from './specs-panel.ts';

async function loaded() {
  const [client, server] = memoryTransportPair();
  serveMock(server);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const specs = createSpecs();
  specs.attach(rpc);
  await specs.load('shop');
  return specs;
}

async function render(specs: Awaited<ReturnType<typeof loaded>>, canLaunch: boolean) {
  const { createSSRApp, h } = await import('vue');
  const { renderToString } = await import('vue/server-renderer');
  const { default: Specs } = await import('../src/specs/Specs.vue');
  const { default: SpecEntry } = await import('../src/specs/SpecEntry.vue');
  const layout = createLayout(noStorage);
  return renderToString(
    createSSRApp({
      render: () => [
        h(Specs, { specs, layout, workspace: 'shop', canLaunch }),
        h(SpecEntry, { specs }),
      ],
    }),
  );
}

test('the panel shows each folder with what changed, and an entry once opened', async () => {
  const specs = await loaded();
  const page = await render(specs, true);
  expect(page).toContain('revision 45');
  expect(page).toContain('checkout#9.2');
  expect(page).toContain('cache (cache layer) read rev 44');
  expect(page).toContain('draft.md');
  expect(page).toContain('Regenerate these entries');
  expect(page).not.toMatch(/data-testid="specs-regen"[^>]* disabled/);

  await specs.show(specs.state.folders[0]!, 'checkout');
  expect(await render(specs, true)).toContain('An open cart is not an order.');
  specs.back();
  expect(specs.state.shown).toBeNull();
});

test('without a session to ask, regenerating is disabled', async () => {
  expect(await render(await loaded(), false)).toMatch(/data-testid="specs-regen"[^>]* disabled/);
});

test('the panel is shown from the palette', () => {
  const found = listed(COMMANDS, host()).find((command) => command.id === 'specs');
  const opened = host();
  void found!.run(opened, '');
  expect(opened.calls).toEqual(['specs']);
});

test('each attachment shows its holder, with a form to add one', async () => {
  const page = await render(await loaded(), true);
  expect(page).toContain('>workspace</span>');
  expect(page).toContain('data-testid="specs-attach"');
  expect(page).toContain('detach');
});

test('a refused attach keeps the list and says why', async () => {
  const specs = createSpecs();
  const [client, server] = memoryTransportPair();
  serveMock(server);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  specs.attach({
    ...rpc,
    request: ((method: string, params: never) =>
      method === 'spec.attach'
        ? Promise.reject(new Error('line 3: unknown key'))
        : rpc.request(method as 'spec.list', params)) as typeof rpc.request,
  });
  await specs.load('shop');
  expect(await specs.attachFolder('/x', { level: 'workspace' })).toBe(false);
  expect(specs.state.error).toBe('line 3: unknown key');
  expect(specs.state.folders.length).toBeGreaterThan(0);
});

function serving(file: string, text: string) {
  const specs = createSpecs();
  const openPage = vi.fn((_file: string) => Promise.resolve());
  specs.attach({
    on: () => () => {},
    request: (method: string) =>
      Promise.resolve(method === 'spec.read' ? { file, text, revision: null } : { folders: [] }),
  } as unknown as Parameters<typeof specs.attach>[0]);
  return { specs, openPage };
}

const FOLDER = { path: '/specs', indexFile: 'rucher-index.yaml' } as SpecFolderView;

test('an HTML entry is opened with the file the server names, not shown', async () => {
  const { specs, openPage } = serving('/real/page.HTML', '<p>hi</p>');
  await specs.load('shop');
  await specs.show(FOLDER, '../typed', openPage);
  expect(openPage.mock.calls).toEqual([['/real/page.HTML']]);
  expect(specs.state.shown).toBeNull();
});

test('a link written by a model never reaches the command that opens a file', async () => {
  const link = '[open](file:///tmp/evil.html) and [it](/tmp/evil.html)';
  const { specs, openPage } = serving('/specs/notes.md', link);
  await specs.load('shop');
  await specs.show(FOLDER, 'notes', openPage);
  expect(await render(specs, true)).toContain('file:///tmp/evil.html');
  expect(openPage).not.toHaveBeenCalled();

  // A click on such a link is a navigation: nothing else in the page calls the command.
  const source = join(import.meta.dirname, '../src');
  const callers = readdirSync(source, { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.(ts|vue)$/.test(path))
    .filter((path) => /openPage|open_spec_page/.test(readFileSync(join(source, path), 'utf8')));
  expect(callers.sort()).toEqual([
    'platform/platform.ts',
    'platform/tauri.ts',
    'specs/Specs.vue',
    'specs/store.ts',
  ]);
});

test('the palette shows the panel where the gesture is', () => {
  for (const [id, args, at] of [
    ['spec-attach', ' ~/specs ', { to: 'attach', path: '~/specs' }],
    ['spec-detach', '', { to: 'detach' }],
    ['spec-move', '', { to: 'move' }],
  ] as const) {
    const asked: unknown[] = [];
    const opened = { ...host(), showSpecs: (where?: unknown) => void asked.push(where) };
    void listed(COMMANDS, opened)
      .find((command) => command.id === id)!
      .run(opened, args);
    expect(asked).toEqual([at]);
  }
});

test('a folder refused for want of an index has its agent launched, or says why not', async () => {
  const specs = await loaded();
  const [client, server] = memoryTransportPair();
  serveMock(server);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const spec = { folder: '/shop/specs', attach: 'workspace' };
  const launched: unknown[] = [];
  let refusal: Error | undefined;
  specs.attach({
    ...rpc,
    request: ((method: string, params: never) => {
      if (method === 'spec.attach') {
        return Promise.reject(Object.assign(new Error('No index'), { data: { spec } }));
      }
      if (method !== 'agent.create') return rpc.request(method as 'spec.list', params);
      launched.push(params);
      return refusal
        ? Promise.reject(refusal)
        : Promise.resolve({ agent: { name: 'specs-index' } });
    }) as typeof rpc.request,
  });
  expect(await specs.attachFolder('/shop/specs', { level: 'workspace' })).toBe(false);
  expect(specs.state.create).toEqual(spec);
  expect(await render(specs, true)).toContain('Create the index');

  expect(await specs.index('shop-cache', specs.state.create!)).toBe(true);
  expect(launched).toEqual([{ session: 'shop-cache', spec }]);
  expect(await render(specs, true)).toContain('specs-index launched');

  refusal = new Error('specs-index is already at work');
  expect(await specs.index('shop-cache', spec)).toBe(false);
  expect(await render(specs, true)).toContain('already at work');
});

function answering() {
  const specs = createSpecs();
  const lists: { resolve: (paths: string[]) => void; reject: () => void }[] = [];
  specs.attach({
    on: () => () => {},
    request: () =>
      new Promise((resolve, reject) => {
        lists.push({
          resolve: (paths) => resolve({ folders: paths.map((path) => ({ path })) }),
          reject: () => reject(new Error('gone')),
        });
      }),
  } as unknown as Parameters<typeof specs.attach>[0]);
  const paths = () => specs.state.folders.map((folder) => folder.path);
  return { specs, lists, paths };
}

test('a reread that is pending or fails does not discard what the load read', async () => {
  const { specs, lists, paths } = answering();
  const load = specs.load('shop');
  const refresh = specs.refresh();
  lists[0]!.resolve(['/a']);
  await load;
  expect(paths()).toEqual(['/a']);
  lists[1]!.reject();
  await refresh;
  expect(paths()).toEqual(['/a']);
});

test('a list older than the one shown is dropped', async () => {
  const { specs, lists, paths } = answering();
  const load = specs.load('shop');
  const refresh = specs.refresh();
  lists[1]!.resolve(['/b']);
  await refresh;
  lists[0]!.resolve(['/a']);
  await load;
  expect(paths()).toEqual(['/b']);
});

function deferred() {
  const specs = createSpecs();
  const calls: { method: string; resolve: (value: unknown) => void; reject: (e: Error) => void }[] =
    [];
  specs.attach({
    on: () => () => {},
    request: (method: string) =>
      new Promise((resolve, reject) => calls.push({ method, resolve, reject })),
  } as unknown as Parameters<typeof specs.attach>[0]);
  const list = (path: string) => ({ folders: [{ path }] });
  return { specs, calls, list };
}

const refusal = () =>
  Object.assign(new Error('No index'), { data: { spec: { folder: '/a', attach: 'workspace' } } });

test('what was asked before a switch neither lists nor shows after it', async () => {
  for (const turned of ['load', 'turn'] as const) {
    const { specs, calls, list } = deferred();
    const first = specs.load('shop');
    calls[0]!.resolve(list('/a'));
    await first;
    const accepted = specs.attachFolder('/x', { level: 'workspace' });
    const refused = specs.attachFolder('/y', { level: 'workspace' });
    const read = specs.show(FOLDER, 'checkout');
    // A folded panel reads nothing: it only tells of the switch.
    if (turned === 'load') void specs.load('blog');
    else specs.turn('blog');
    const asked = calls.length;
    calls[1]!.resolve({});
    calls[2]!.reject(refusal());
    calls[3]!.resolve({ file: '/a/checkout.md', text: 'a', revision: null });
    expect(await Promise.all([accepted, refused, read])).toEqual([true, false, undefined]);
    expect(calls.length).toBe(asked);
    expect([specs.state.error, specs.state.create, specs.state.shown]).toEqual([null, null, null]);
  }
});

test('a list read ends the error of a failed one, and keeps a refusal', async () => {
  const { specs, calls, list } = deferred();
  const load = specs.load('shop');
  calls[0]!.reject(new Error('Connection closed'));
  await load;
  expect(specs.state.error).toBe('Connection closed');
  const again = specs.refresh();
  calls[1]!.resolve(list('/a'));
  await again;
  expect(specs.state.error).toBeNull();

  const attach = specs.attachFolder('/x', { level: 'workspace' });
  calls[2]!.reject(refusal());
  await attach;
  const kept = specs.refresh();
  calls[3]!.resolve(list('/a'));
  await kept;
  expect([specs.state.error, specs.state.create?.folder]).toEqual(['No index', '/a']);
});
