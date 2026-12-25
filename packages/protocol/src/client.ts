import * as z from 'zod/v4';
import type { ClientInfo } from './actor.ts';
import { ERROR_CODES, INVALID_RESULT, ProtocolError, TIMED_OUT } from './errors.ts';
import { type EventName, type EventPayload } from './events.ts';
import { encodeLine } from './framing.ts';
import { failure, type Id, parseLine, type Request, request, type Response } from './jsonrpc.ts';
import { METHODS, type MethodName, type MethodParams, type MethodResult } from './methods.ts';
import type { Transport } from './transport.ts';
import { PROTOCOL_VERSION } from './version.ts';

export const DEFAULT_TIMEOUT_MS = 30_000;

export interface ClientOptions {
  timeoutMs?: number;
}

export interface RequestOptions {
  timeoutMs?: number;
}

export interface Client {
  request<M extends MethodName>(
    method: M,
    params: MethodParams<M>,
    options?: RequestOptions,
  ): Promise<MethodResult<M>>;
  on<E extends EventName>(event: E, listener: (payload: EventPayload<E>) => void): () => void;
  onClose(listener: (error?: Error) => void): void;
  close(): void;
  readonly isClosed: boolean;
}

interface Pending {
  method: MethodName;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function createClient(transport: Transport, options: ClientOptions = {}): Client {
  const defaultTimeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pending = new Map<Id, Pending>();
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const closeListeners: ((error?: Error) => void)[] = [];
  let nextId = 1;
  let closed = false;

  transport.onLine((line) => {
    let message;
    try {
      message = parseLine(line);
    } catch {
      return;
    }
    if (message.kind === 'response') settle(message.message);
    else if (message.kind === 'notification') {
      for (const listener of listeners.get(message.message.method) ?? []) {
        listener(message.message.params);
      }
    } else {
      transport.send(
        encodeLine(
          failure(message.message.id, {
            code: ERROR_CODES.METHOD_NOT_FOUND,
            message: 'Clients serve no methods',
          }),
        ),
      );
    }
  });

  transport.onClose((error) => {
    closed = true;
    const reason = new ProtocolError(
      ERROR_CODES.SERVER_UNAVAILABLE,
      error ? `Connection closed: ${error.message}` : 'Connection closed',
    );
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(reason);
    }
    pending.clear();
    for (const listener of closeListeners) listener(error);
  });

  function settle(response: Response): void {
    if (response.id === null) return;
    const entry = pending.get(response.id);
    if (!entry) return;
    pending.delete(response.id);
    clearTimeout(entry.timer);
    if ('error' in response) {
      entry.reject(ProtocolError.from(response.error));
      return;
    }
    const spec = METHODS[entry.method];
    if (spec.status === 'draft') {
      entry.resolve(response.result);
      return;
    }
    const parsed = spec.result.safeParse(response.result);
    if (parsed.success) entry.resolve(parsed.data);
    else {
      entry.reject(
        new ProtocolError(
          ERROR_CODES.INTERNAL_ERROR,
          `Invalid ${entry.method} result: ${z.prettifyError(parsed.error)}`,
          { kind: INVALID_RESULT, method: entry.method },
        ),
      );
    }
  }

  return {
    request(method, params, requestOptions = {}) {
      if (closed) {
        return Promise.reject(
          new ProtocolError(ERROR_CODES.SERVER_UNAVAILABLE, 'Connection closed'),
        );
      }
      const spec = METHODS[method];
      let wire: unknown = params;
      if (spec.status === 'final') {
        const parsed = spec.params.safeParse(params);
        if (!parsed.success) {
          return Promise.reject(
            new ProtocolError(
              ERROR_CODES.INVALID_PARAMS,
              `Invalid ${method} params: ${z.prettifyError(parsed.error)}`,
            ),
          );
        }
        wire = parsed.data;
      }
      const id = nextId++;
      const timeoutMs = requestOptions.timeoutMs ?? defaultTimeout;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(
            new ProtocolError(
              ERROR_CODES.INTERNAL_ERROR,
              `${method} timed out after ${timeoutMs} ms`,
              { kind: TIMED_OUT, method },
            ),
          );
        }, timeoutMs);
        pending.set(id, {
          method,
          resolve: resolve as (value: unknown) => void,
          reject,
          timer,
        });
        if (!transport.send(encodeLine(request(id, method, wire as Request['params'])))) {
          clearTimeout(timer);
          pending.delete(id);
          reject(new ProtocolError(ERROR_CODES.SERVER_UNAVAILABLE, 'Connection closed'));
        }
      });
    },
    on(event, listener) {
      let set = listeners.get(event);
      if (!set) listeners.set(event, (set = new Set()));
      const entry = listener as (payload: unknown) => void;
      set.add(entry);
      return () => set.delete(entry);
    },
    onClose(listener) {
      closeListeners.push(listener);
    },
    close() {
      transport.close();
    },
    get isClosed() {
      return closed;
    },
  };
}

// A server speaking another protocol version is refused.
export async function handshake(
  client: Client,
  clientInfo: ClientInfo,
): Promise<MethodResult<'initialize'>> {
  const result = await client.request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    client: clientInfo,
  });
  if (result.protocolVersion !== PROTOCOL_VERSION) {
    client.close();
    throw new ProtocolError(
      ERROR_CODES.PROTOCOL_MISMATCH,
      `Server speaks protocol ${result.protocolVersion}, this client ${PROTOCOL_VERSION}`,
      {
        server: result.protocolVersion,
        client: PROTOCOL_VERSION,
        version: result.server.version,
      },
    );
  }
  return result;
}
