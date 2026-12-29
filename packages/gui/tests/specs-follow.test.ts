// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import { createSpecs } from '../src/specs/store.ts';
import { mountPanel } from './specs-panel.ts';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

const FOLDER = '/home/dev/src/other/specs';
const SESSION = { level: 'session', session: 'shop-cache' } as const;
const AGENT = { ...SESSION, level: 'agent', agent: 'cache' } as const;
const WORKSPACE = { level: 'workspace' } as const;

async function loaded() {
  const [client, server] = memoryTransportPair();
  serveMock(server);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const specs = createSpecs();
  specs.attach(rpc);
  await specs.load('shop');
  const found = () => specs.state.folders.find((folder) => folder.path === FOLDER);
  return { rpc, specs, found };
}

test('a folder attached, moved or detached elsewhere is followed', async () => {
  const { rpc, specs, found } = await loaded();
  const at = { workspace: 'shop', folder: FOLDER };

  await rpc.request('spec.attach', { ...at, holder: SESSION });
  await vi.waitFor(() => expect(found()?.holders).toEqual([SESSION]));

  await rpc.request('spec.move', { ...at, from: SESSION, to: AGENT });
  await vi.waitFor(() => expect(found()?.holders).toEqual([AGENT]));

  await rpc.request('spec.move', { ...at, from: AGENT, to: WORKSPACE });
  await vi.waitFor(() => expect(found()?.holders).toEqual([WORKSPACE]));

  await specs.show(found()!, 'checkout');
  await rpc.request('spec.detach', { ...at, holder: WORKSPACE });
  await vi.waitFor(() => expect(found()).toBeUndefined());
  expect(specs.state.shown).toBeNull();
});

async function mounted() {
  const context = await loaded();
  const panel = mountPanel(context.specs);
  cleanups.push(panel.unmount);
  await panel.view.open();
  return { ...context, element: panel.element, click: panel.click };
}

test('coming back to the app reads the list again, keeping the entry shown', async () => {
  const { rpc, specs, found } = await mounted();
  await specs.show(specs.state.folders[0]!, 'checkout');
  const list = vi.spyOn(specs, 'refresh');

  window.dispatchEvent(new Event('focus'));
  expect(list).toHaveBeenCalledTimes(1);
  await list.mock.results[0]!.value;
  expect(specs.state.shown).not.toBeNull();
  expect(found()).toBeUndefined();
  rpc.close();
});

test('unfolding under the pointer shows what changed while folded', async () => {
  const { rpc, found, element, click } = await mounted();
  await click('specs-toggle');
  await rpc.request('spec.attach', { workspace: 'shop', folder: FOLDER, holder: SESSION });
  await click('specs-toggle');
  element
    .querySelector('[data-testid="specs-list"]')!
    .dispatchEvent(new PointerEvent('pointerenter'));
  await vi.waitFor(() => expect(found()).toBeDefined());
});

test('the list does not move under the pointer', async () => {
  const { rpc, found, element } = await mounted();
  const list = element.querySelector('[data-testid="specs-list"]')!;
  list.dispatchEvent(new PointerEvent('pointerenter'));
  await rpc.request('spec.attach', { workspace: 'shop', folder: FOLDER, holder: SESSION });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(found()).toBeUndefined();
  list.dispatchEvent(new PointerEvent('pointerleave'));
  expect(found()).toBeDefined();
});
