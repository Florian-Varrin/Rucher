import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  createClient,
  ERROR_CODES,
  handshake,
  memoryTransportPair,
  type MethodResult,
  type Transport,
} from '@rucher/protocol';
import snapshotFixture from '@rucher/protocol/fixtures/state.snapshot.json' with { type: 'json' };
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { createPupitre, HEARTBEAT_MS } from '../src/pupitre/store.ts';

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
  expect(pupitre.state.sessions.map((item) => item.name)).toEqual(['cache', 'lsp-proto', 'ttl']);
  expect(pupitre.state.selected).toEqual({ session: session.id, agent: null });

  const unnamed = await pupitre.createSession('shop');
  expect(unnamed.name).toBeNull();
  await expect(pupitre.createSession('shop', 'ttl')).rejects.toThrow(
    'A session named "ttl" already exists',
  );
  expect(pupitre.state.selected).toEqual({ session: unnamed.id, agent: null });
});

test('the pupitre shows the harness warning from server.status', async () => {
  const platform = mockPlatform();
  const pupitre = createPupitre({
    ...platform,
    async connect() {
      const transport = await platform.connect();
      return {
        ...transport,
        onLine: (listener) =>
          transport.onLine((line) =>
            listener(line.replace('"warning":null', '"warning":"Claude Code is too old"')),
          ),
      };
    },
  });
  await pupitre.start();
  expect(pupitre.state.warning).toBe('Claude Code is too old');
});

interface Connection {
  server: Transport;
  sent: { method: string; params: Record<string, unknown> }[];
}

// Every connection reaches the same mock state, as a restarted server reads the same Carnet.
function recordingPlatform(options: { failures?: number } = {}) {
  const state = structuredClone(snapshotFixture.response.result) as MethodResult<'state.snapshot'>;
  const connections: Connection[] = [];
  const drop = { changes: false };
  let failures = options.failures ?? 0;
  const platform: Platform = {
    id: 'web',
    connect() {
      if (failures > 0) {
        failures--;
        return Promise.reject(new Error('No Rucher server'));
      }
      const [client, server] = memoryTransportPair();
      serveMock(server, state);
      const connection: Connection = { server, sent: [] };
      connections.push(connection);
      return Promise.resolve({
        ...client,
        send(line) {
          const { method, params } = JSON.parse(line) as Connection['sent'][number];
          connection.sent.push({ method, params });
          return client.send(line);
        },
        onLine(listener) {
          client.onLine((line) => {
            if (!(drop.changes && line.includes('"method":"changes"'))) listener(line);
          });
        },
      });
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
    editText: () => Promise.resolve(null),
    pickFile: () => Promise.resolve(null),
  };
  return { platform, connections, drop };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

function useTimers(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
}

afterEach(() => {
  vi.useRealTimers();
});

test('a lost connection is opened again, subscribed from the last seq and read again', async () => {
  useTimers();
  const { platform, connections } = recordingPlatform();
  const pupitre = createPupitre(platform);
  await pupitre.start();
  expect(pupitre.state.connection).toBe('open');
  pupitre.state.activities['cache/stale'] = 'working';
  const seq = pupitre.state.snapshot!.seq;

  connections[0]!.server.close();
  await flush();
  expect(pupitre.state.connection).toBe('reconnecting');
  expect(connections).toHaveLength(1);

  await vi.advanceTimersByTimeAsync(500);
  await flush();
  expect(connections).toHaveLength(2);
  expect(pupitre.state.connection).toBe('open');
  expect(pupitre.state.activities).toEqual({});
  const methods = connections[1]!.sent.map((request) => request.method);
  expect(methods.slice(0, 4)).toEqual([
    'initialize',
    'state.subscribe',
    'state.snapshot',
    'session.list',
  ]);
  expect(connections[1]!.sent[1]!.params).toEqual({ since: seq });
  pupitre.stop();
});

test('connecting retries with a growing delay, then clears the error once open', async () => {
  useTimers();
  const { platform, connections } = recordingPlatform({ failures: 2 });
  const pupitre = createPupitre(platform);
  await pupitre.start();
  expect(pupitre.state.connection).toBe('connecting');
  expect(pupitre.state.error).toBe('No Rucher server');

  await vi.advanceTimersByTimeAsync(500);
  expect(pupitre.state.connection).toBe('connecting');
  await vi.advanceTimersByTimeAsync(999);
  expect(connections).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  await flush();
  expect(connections).toHaveLength(1);
  expect(pupitre.state.connection).toBe('open');
  expect(pupitre.state.error).toBeNull();
  pupitre.stop();
});

test('a stopped pupitre stays closed', async () => {
  useTimers();
  const { platform, connections } = recordingPlatform();
  const pupitre = createPupitre(platform);
  await pupitre.start();
  pupitre.stop();
  await flush();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(connections).toHaveLength(1);
  expect(pupitre.state.connection).toBe('closed');
});

test('the heartbeat reads the state again only when the feed moved without it', async () => {
  useTimers();
  const { platform, connections, drop } = recordingPlatform();
  const pupitre = createPupitre(platform);
  await pupitre.start();
  const snapshots = () =>
    connections[0]!.sent.filter((request) => request.method === 'state.snapshot').length;
  const before = snapshots();

  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  await flush();
  expect(connections[0]!.sent.at(-1)).toEqual({ method: 'state.subscribe', params: {} });
  expect(snapshots()).toBe(before);

  drop.changes = true;
  const seq = pupitre.state.snapshot!.seq;
  await pupitre.request('session.resume', { session: pupitre.state.sessions[0]!.id });
  await flush();
  expect(pupitre.state.snapshot!.seq).toBe(seq);

  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  await flush();
  expect(snapshots()).toBe(before + 1);
  expect(pupitre.state.snapshot!.seq).toBe(seq + 1);
  pupitre.stop();
});
