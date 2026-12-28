import { mkdtempSync } from 'node:fs';
import { once } from 'node:events';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { ERROR_CODES, type ProtocolError } from '../src/index.ts';
import { connectOrSpawn, connectSocket, socketTransport } from '../src/node.ts';
import { fakeServer, INITIALIZE, STATUS } from './helpers.ts';

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

function socketPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'rucher-protocol-')), 'server.sock');
}

function listen(path: string): Promise<Server> {
  const server = createServer((socket) => {
    fakeServer(socketTransport(socket), {
      initialize: INITIALIZE,
      'server.status': () => STATUS,
    });
  });
  servers.push(server);
  return new Promise((resolve) => server.listen(path, () => resolve(server)));
}

async function codeOf(promise: Promise<unknown>): Promise<number | undefined> {
  try {
    await promise;
  } catch (error) {
    return (error as ProtocolError).code;
  }
  return undefined;
}

test('without a server and without spawn, the server is unavailable', async () => {
  const code = await codeOf(
    connectOrSpawn({ socketPath: socketPath(), clientInfo: { name: 't' } }),
  );
  expect(code).toBe(ERROR_CODES.SERVER_UNAVAILABLE);
});

test('connects to a running server and completes the handshake', async () => {
  const path = socketPath();
  await listen(path);
  const client = await connectOrSpawn({ socketPath: path, clientInfo: { name: 't' } });
  expect(await client.request('server.status', {})).toEqual(STATUS);
  client.close();
});

test('closing lets go of a server that never ends its side', async () => {
  const path = socketPath();
  const stuck: Socket[] = [];
  const server = createServer({ allowHalfOpen: true }, (socket) => stuck.push(socket.resume()));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const socket = await connectSocket(path);
  const closed = once(socket, 'close');

  socketTransport(socket).close();

  await closed;
  for (const held of stuck) held.destroy();
});

test('spawns the server once, then retries until it listens', async () => {
  const path = socketPath();
  let spawns = 0;
  const client = await connectOrSpawn({
    socketPath: path,
    clientInfo: { name: 't' },
    retryMs: 5,
    spawn: () => {
      spawns += 1;
      setTimeout(() => void listen(path), 30);
    },
  });
  expect(spawns).toBe(1);
  expect((await client.request('server.status', {})).runners).toBe(0);
  client.close();
});

test('a spawned server that never listens times out as unavailable', async () => {
  const code = await codeOf(
    connectOrSpawn({
      socketPath: socketPath(),
      clientInfo: { name: 't' },
      retryMs: 5,
      spawnTimeoutMs: 40,
      spawn: () => {},
    }),
  );
  expect(code).toBe(ERROR_CODES.SERVER_UNAVAILABLE);
});
