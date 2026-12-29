import { expect, test } from 'vite-plus/test';
import {
  createClient,
  ERROR_CODES,
  handshake,
  invalidResultMethod,
  memoryTransportPair,
  ProtocolError,
  protocolMismatch,
} from '../src/index.ts';
import { fakeServer, INITIALIZE, NO_REPLY, STATUS } from './helpers.ts';

async function rejection(promise: Promise<unknown>): Promise<ProtocolError> {
  try {
    await promise;
  } catch (error) {
    return error as ProtocolError;
  }
  throw new Error('expected a rejection');
}

test('a final method validates its params and its result', async () => {
  const [left, right] = memoryTransportPair();
  const server = fakeServer(right, {
    'server.status': () => STATUS,
    'session.close': () => ({ session: { id: 'cache' } }),
  });
  const client = createClient(left);
  expect(await client.request('server.status', {})).toEqual(STATUS);
  const invalidParams = await rejection(client.request('session.close', { session: '' }));
  expect(invalidParams.code).toBe(ERROR_CODES.INVALID_PARAMS);
  expect(server.received.map((request) => request.method)).toEqual(['server.status']);
  const invalidResult = await rejection(client.request('session.close', { session: 'cache' }));
  expect(invalidResult.code).toBe(ERROR_CODES.INTERNAL_ERROR);
  expect(invalidResultMethod(invalidResult)).toBe('session.close');
  expect(invalidResultMethod(invalidParams)).toBeNull();
});

test('a server error is rejected with its code and data', async () => {
  const [left, right] = memoryTransportPair();
  fakeServer(right, {});
  const client = createClient(left);
  const error = await rejection(client.request('waves.launch', { plan: 1 }));
  expect(error.code).toBe(ERROR_CODES.METHOD_NOT_FOUND);
  expect(error.message).toBe('waves.launch');
});

test('a request times out, and closing rejects what is pending', async () => {
  const [left, right] = memoryTransportPair();
  fakeServer(right, { 'server.status': () => NO_REPLY });
  const client = createClient(left);
  const timedOut = await rejection(client.request('server.status', {}, { timeoutMs: 10 }));
  expect(timedOut.message).toMatch(/timed out/);
  const pending = client.request('server.status', {});
  right.close();
  expect((await rejection(pending)).code).toBe(ERROR_CODES.SERVER_UNAVAILABLE);
  expect(client.isClosed).toBe(true);
  expect((await rejection(client.request('server.status', {}))).code).toBe(
    ERROR_CODES.SERVER_UNAVAILABLE,
  );
});

test('events reach their listeners until they unsubscribe', async () => {
  const [left, right] = memoryTransportPair();
  const server = fakeServer(right, { 'server.status': () => STATUS });
  const client = createClient(left);
  const seen: unknown[] = [];
  const off = client.on('agent.status', (payload) => seen.push(payload));
  server.notify('agent.status', { name: 'cache', status: 'review', actor: 'human' });
  server.notify('usage', { inputTokens: 1 });
  await client.request('server.status', {});
  off();
  server.notify('agent.status', { name: 'cache', status: 'apply' });
  await client.request('server.status', {});
  expect(seen).toEqual([{ name: 'cache', status: 'review', actor: 'human' }]);
});

test('the handshake refuses another protocol version', async () => {
  const [left, right] = memoryTransportPair();
  const server = fakeServer(right, { initialize: INITIALIZE });
  expect((await handshake(createClient(left), { name: 'test' })).server.name).toBe('rucher');
  expect(server.received[0]?.params).toEqual({ protocolVersion: 9, client: { name: 'test' } });

  for (const version of [8, 10]) {
    const [other, otherServer] = memoryTransportPair();
    fakeServer(otherServer, {
      initialize: () => ({
        protocolVersion: version,
        server: { name: 'rucher', version: '9.0.0' },
      }),
    });
    const error = await rejection(handshake(createClient(other), { name: 'test' }));
    expect(error.code).toBe(ERROR_CODES.PROTOCOL_MISMATCH);
    expect(error.data).toEqual({ server: version, client: 9, version: '9.0.0' });
  }
});

test('a request the transport could not send fails at once', async () => {
  const client = createClient({
    send: () => false,
    onLine: () => {},
    onClose: () => {},
    close: () => {},
  });
  const error = await rejection(client.request('server.status', {}, { timeoutMs: 60_000 }));
  expect(error.code).toBe(ERROR_CODES.SERVER_UNAVAILABLE);
});

test('a mismatch error is read back, with or without the server details', () => {
  const full = new ProtocolError(ERROR_CODES.PROTOCOL_MISMATCH, 'm', {
    server: 1,
    client: 2,
    version: '0.7.0',
    runners: 2,
    busy: 1,
  });
  expect(protocolMismatch(full)).toEqual({
    server: 1,
    client: 2,
    version: '0.7.0',
    runners: 2,
    busy: 1,
  });
  expect(
    protocolMismatch(
      new ProtocolError(ERROR_CODES.PROTOCOL_MISMATCH, 'm', { server: 1, client: 2 }),
    ),
  ).toEqual({
    server: 1,
    client: 2,
  });
  expect(protocolMismatch(new ProtocolError(ERROR_CODES.PROTOCOL_MISMATCH, 'm'))).toBeNull();
  expect(protocolMismatch(new Error('x'))).toBeNull();
});
