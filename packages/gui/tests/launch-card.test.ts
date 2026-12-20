import { expect, test, vi } from 'vite-plus/test';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import LaunchCard from '../src/launch/LaunchCard.vue';
import { createChat } from '../src/chat/store.ts';
import { createLauncher } from '../src/launch/store.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { createPupitre } from '../src/pupitre/store.ts';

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
  const pupitre = createPupitre(mockPlatform());
  await pupitre.start();
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const request = vi.spyOn(rpc, 'request');
  const launcher = createLauncher();
  launcher.attach(rpc);

  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs' });
  const render = () =>
    renderToString(createSSRApp(LaunchCard, { pupitre, chat: createChat(), launcher }));
  let html = await render();
  expect(html).toContain('data-testid="launch-kind-research"');
  expect(html).not.toContain('data-testid="launch-summary"');

  launcher.state.form.pick = 'research';
  launcher.changed();
  await vi.waitFor(() => expect(launcher.state.suggestion).not.toBeNull());
  expect(request.mock.calls.map((call) => call[0])).toContain('launch.suggest');
  html = await render();
  expect(html).toContain('data-testid="launch-summary"');
  expect(html).toContain('research · fork');

  const result = await launcher.launch();
  expect(request.mock.calls.map((call) => call[0])).toContain('agent.create');
  expect(result?.agent.kind).toBe('research');
});
