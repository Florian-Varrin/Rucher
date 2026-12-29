// @vitest-environment happy-dom
import { createApp, h, nextTick } from 'vue';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import Specs from '../src/specs/Specs.vue';
import { createSpecs } from '../src/specs/store.ts';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

const FOLDER = '/home/dev/src/other/specs';
const SESSION = { level: 'session', session: 'shop-cache' } as const;
const AGENT = { ...SESSION, level: 'agent', agent: 'cache' } as const;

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

  await specs.show(found()!, 'checkout');
  await rpc.request('spec.detach', { ...at, holder: AGENT });
  await vi.waitFor(() => expect(found()).toBeUndefined());
  expect(specs.state.shown).toBeNull();
});

async function mounted() {
  const context = await loaded();
  const element = document.createElement('div');
  document.body.append(element);
  const app = createApp({
    render: () =>
      h(Specs, { ref: 'view', specs: context.specs, workspace: 'shop', canLaunch: true }),
  });
  const root = app.mount(element);
  cleanups.push(() => {
    app.unmount();
    element.remove();
  });
  await (root.$refs.view as unknown as { open(): Promise<void> }).open();
  return { ...context, element };
}

test('a workspace folder, which the feed does not tell, is read on coming back', async () => {
  const { rpc, specs, found } = await mounted();
  await specs.show(specs.state.folders[0]!, 'checkout');
  await rpc.request('spec.attach', {
    workspace: 'shop',
    folder: FOLDER,
    holder: { level: 'workspace' },
  });
  await nextTick();
  expect(found()).toBeUndefined();

  window.dispatchEvent(new Event('focus'));
  await vi.waitFor(() => expect(found()).toBeDefined());
  expect(specs.state.shown).not.toBeNull();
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
