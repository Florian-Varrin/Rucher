import { expect, test } from 'vite-plus/test';
import { createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import { COMMANDS, listed } from '../src/shell/commands.ts';
import { createSpecs } from '../src/specs/store.ts';
import { host } from './command-host.ts';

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

async function render(specs: Awaited<ReturnType<typeof loaded>>, canAsk: boolean) {
  const { createSSRApp, h } = await import('vue');
  const { renderToString } = await import('vue/server-renderer');
  const { default: Specs } = await import('../src/specs/Specs.vue');
  return renderToString(
    createSSRApp({ render: () => h(Specs, { specs, workspace: 'shop', canAsk }) }),
  );
}

test('the window shows each folder with what changed, and an entry once opened', async () => {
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

test('the window opens from the palette', () => {
  const found = listed(COMMANDS, host()).find((command) => command.id === 'specs');
  const opened = host();
  void found!.run(opened, '');
  expect(opened.calls).toEqual(['specs']);
});

test('the list stays mounted under an open entry, so going back finds its place', async () => {
  const specs = await loaded();
  await specs.show(specs.state.folders[0]!, 'checkout');
  const page = await render(specs, true);
  expect(page).toContain('An open cart is not an order.');
  expect(page).toMatch(/data-testid="specs-list" style="display:none;?"/);
  expect(page).toContain('All entries (2)');
});
