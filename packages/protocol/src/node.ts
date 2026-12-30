import { connect, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ClientInfo } from './actor.ts';
import { type Client, type ClientOptions, createClient, handshake } from './client.ts';
import { ERROR_CODES, ProtocolError } from './errors.ts';
import { createLineDecoder } from './framing.ts';
import type { Transport } from './transport.ts';

export function socketTransport(socket: Socket): Transport {
  const decoder = createLineDecoder();
  const lineListeners: ((line: string) => void)[] = [];
  const closeListeners: ((error?: Error) => void)[] = [];
  let failure: Error | undefined;
  socket.on('data', (chunk: Buffer) => {
    let lines: string[];
    try {
      lines = decoder.push(chunk);
    } catch (error) {
      socket.destroy(error as Error);
      return;
    }
    for (const line of lines) for (const listener of lineListeners) listener(line);
  });
  socket.on('error', (error) => {
    failure = error;
  });
  socket.on('close', () => {
    for (const listener of closeListeners) listener(failure);
  });
  return {
    send(line) {
      if (socket.destroyed) return false;
      socket.write(line);
      return true;
    },
    onLine(listener) {
      lineListeners.push(listener);
    },
    onClose(listener) {
      closeListeners.push(listener);
    },
    close() {
      // Once flushed, not only ended: a stuck peer never ends its side, which keeps the process alive.
      socket.end(() => socket.destroy());
    },
  };
}

export function connectSocket(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    socket.once('connect', () => {
      socket.off('error', reject);
      resolve(socket);
    });
    socket.once('error', reject);
  });
}

export interface ConnectOrSpawnOptions extends ClientOptions {
  socketPath: string;
  clientInfo: ClientInfo;
  // Starts the server in the background; without it a missing server is an error.
  spawn?: () => Promise<void> | void;
  spawnTimeoutMs?: number;
  retryMs?: number;
}

const NO_SERVER = new Set(['ENOENT', 'ECONNREFUSED']);

export async function connectOrSpawn(options: ConnectOrSpawnOptions): Promise<Client> {
  const socket = await connectWithSpawn(options);
  const client = createClient(
    socketTransport(socket),
    options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs },
  );
  try {
    await handshake(client, options.clientInfo);
  } catch (error) {
    // Not only ended: a stuck server never ends its side, which would keep this process alive.
    socket.destroy();
    throw error;
  }
  return client;
}

async function connectWithSpawn(options: ConnectOrSpawnOptions): Promise<Socket> {
  try {
    return await connectSocket(options.socketPath);
  } catch (error) {
    if (!isNoServer(error)) throw error;
    if (!options.spawn) throw unavailable(options.socketPath, error);
  }
  await options.spawn();
  const deadline = Date.now() + (options.spawnTimeoutMs ?? 10_000);
  let delay = options.retryMs ?? 50;
  for (;;) {
    try {
      return await connectSocket(options.socketPath);
    } catch (error) {
      if (!isNoServer(error)) throw error;
      if (Date.now() + delay > deadline) throw unavailable(options.socketPath, error);
    }
    await sleep(delay);
    delay = Math.min(delay * 2, 1000);
  }
}

function isNoServer(error: unknown): boolean {
  return NO_SERVER.has((error as NodeJS.ErrnoException).code ?? '');
}

function unavailable(socketPath: string, cause: unknown): ProtocolError {
  const error = new ProtocolError(
    ERROR_CODES.SERVER_UNAVAILABLE,
    `No Rucher server on ${socketPath}`,
    { socketPath },
  );
  error.cause = cause;
  return error;
}
