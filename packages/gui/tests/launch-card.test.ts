import { expect, test, vi } from 'vite-plus/test';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import LaunchCard from '../src/launch/LaunchCard.vue';
import { createChat } from '../src/chat/store.ts';
import { createLauncher } from '../src/launch/store.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { createDesk } from '../src/desk/store.ts';

const SESSION = '0f8c1a2e-5b7d-4c3a-9e21-6d4f8a0b2c11';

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

// No DOM here: the card is rendered on the server side, and its keys and clicks are
// played through the store calls they make.
test('picking a kind asks launch.suggest, the card shows the line, and launching creates the agent', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const request = vi.spyOn(rpc, 'request');
  const launcher = createLauncher();
  launcher.attach(rpc);

  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs' });
  const render = () =>
    renderToString(createSSRApp(LaunchCard, { desk, chat: createChat(), launcher }));
  let html = await render();
  expect(html).toContain('data-testid="launch-kind-research"');
  expect(html).toContain('data-testid="launch-selector"');
  expect(html).not.toContain('data-testid="launch-mission"');
  expect(html).not.toContain('data-testid="launch-summary"');

  launcher.state.form.pick = 'research';
  await launcher.direct();
  await vi.waitFor(() => expect(launcher.state.suggestion).not.toBeNull());
  expect(request.mock.calls.map((call) => call[0])).toContain('launch.suggest');
  html = await render();
  expect(html).toContain('data-testid="launch-summary"');
  expect(html).toContain('research · fork');

  const result = await launcher.launch();
  expect(request.mock.calls.map((call) => call[0])).toContain('agent.create');
  expect(result?.agent.kind).toBe('research');
});

test('asking the main shows a ready card that launches with its id', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const request = vi.spyOn(rpc, 'request');
  const launcher = createLauncher();
  launcher.attach(rpc);

  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs. Then report.', pick: 'research' });
  const id = await launcher.ask();
  expect(id).toBeGreaterThan(0);
  expect(request).toHaveBeenCalledWith(
    'launch.request',
    expect.objectContaining({ instruction: 'Audit the TTLs. Then report.', kind: 'research' }),
  );

  const cards = async () =>
    (await rpc.request('state.snapshot', {})).workspaces
      .flatMap((workspace) => workspace.sessions)
      .find((view) => view.id === SESSION)!.cards;
  await vi.waitFor(async () => expect((await cards())[0]?.status).toBe('ready'));
  const [card] = await cards();

  await launcher.openCard(SESSION, 'shop', card!, []);
  expect(launcher.state.step).toBe('card');
  expect(launcher.state.card).toBe(id);
  expect(launcher.state.form.label).toBe('Audit the TTLs.');
  expect(launcher.state.suggestion?.models.length).toBeGreaterThan(0);
  const html = await renderToString(
    createSSRApp(LaunchCard, { desk, chat: createChat(), launcher }),
  );
  expect(html).toContain('data-testid="launch-summary"');
  expect(html).toContain('data-testid="launch-dismiss"');
  expect(html).toContain('data-testid="launch-mission-view"');

  const result = await launcher.launch();
  expect(request).toHaveBeenCalledWith('agent.create', expect.objectContaining({ card: id }));
  expect(result?.agent.kind).toBe('research');
  expect(await cards()).toEqual([]);
});

test('after launch direct the name and the suggestion arrive together', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const launcher = createLauncher();
  launcher.attach(rpc);
  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs', pick: 'research' });
  launcher.state.form.name = '';
  const seen: [string, boolean][] = [];
  const done = launcher.direct();
  await vi.waitFor(() => expect(launcher.state.suggestion).not.toBeNull());
  seen.push([launcher.state.form.name, launcher.state.suggestion !== null]);
  await done;
  expect(seen[0]![0]).not.toBe('');
  expect(launcher.problem()).toBeNull();
});

test('dismissing a ready card removes it, and a direct card has no dismiss', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const launcher = createLauncher();
  launcher.attach(rpc);
  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs', pick: 'research' });
  await launcher.direct();
  expect(launcher.state.card).toBeNull();
  expect(await launcher.dismiss()).toBe(false);
  launcher.back();
  expect(launcher.state.step).toBe('request');

  const id = await launcher.ask();
  const cards = async () =>
    (await rpc.request('state.snapshot', {})).workspaces
      .flatMap((workspace) => workspace.sessions)
      .find((view) => view.id === SESSION)!.cards;
  await vi.waitFor(async () => expect((await cards())[0]?.status).toBe('ready'));
  await launcher.open(SESSION, 'shop', {});
  await launcher.openCard(SESSION, 'shop', (await cards())[0]!, []);
  expect(launcher.state.card).toBe(id);
  expect(await launcher.dismiss()).toBe(true);
  expect(await cards()).toEqual([]);
});
