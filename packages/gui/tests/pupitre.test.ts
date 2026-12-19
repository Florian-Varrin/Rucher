import { expect, test } from 'vite-plus/test';
import { createClient, ERROR_CODES, handshake, memoryTransportPair } from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { createPupitre } from '../src/pupitre/store.ts';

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
    openInEditor: () => Promise.resolve(),
    editText: () => Promise.resolve(null),
    pickFile: () => Promise.resolve(null),
  };
}

test('the pupitre loads the fixtures state and answers a permission', async () => {
  const pupitre = createPupitre(mockPlatform());
  await pupitre.start();
  expect(pupitre.state.connection).toBe('open');
  expect(pupitre.state.error).toBeNull();
  const runner = pupitre.state.snapshot!.runners[0]!;
  expect(runner.permissions.map((permission) => permission.id)).toEqual(['perm-3', 'perm-ask']);

  await pupitre.resolvePermission('perm-3', 'allow');
  await pupitre.resolvePermission('perm-ask', 'allow', { 'Which cache store?': 'Redis' });
  expect(pupitre.state.snapshot!.runners[0]!.permissions).toEqual([]);
});

test('the mock refuses what its fixtures do not play', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  await expect(rpc.request('server.stop', {})).rejects.toMatchObject({
    code: ERROR_CODES.NOT_SUPPORTED,
  });
});

test('a new session is created active in its workspace, listed and selected', async () => {
  const pupitre = createPupitre(mockPlatform());
  await pupitre.start();
  const session = await pupitre.createSession('shop', 'ttl');
  expect(session).toMatchObject({ name: 'ttl', workspace: 'shop', kind: 'active' });
  expect(pupitre.state.sessions.map((item) => item.name)).toEqual(['cache', 'ttl']);
  expect(pupitre.state.selected).toEqual({ session: session.id, agent: null });

  const unnamed = await pupitre.createSession('shop');
  expect(unnamed.name).toBeNull();
  await expect(pupitre.createSession('shop', 'ttl')).rejects.toThrow(
    'A session named "ttl" already exists',
  );
  expect(pupitre.state.selected).toEqual({ session: unnamed.id, agent: null });
});
