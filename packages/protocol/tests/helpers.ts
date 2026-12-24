import {
  ERROR_CODES,
  encodeLine,
  failure,
  parseLine,
  type Request,
  success,
  type Transport,
} from '../src/index.ts';

export type Handler = (request: Request) => unknown;

// A minimal server end: answers requests through `handlers`, records them, and can notify.
export function fakeServer(transport: Transport, handlers: Record<string, Handler>) {
  const received: Request[] = [];
  transport.onLine((line) => {
    const message = parseLine(line);
    if (message.kind !== 'request') return;
    received.push(message.message);
    const handler = handlers[message.message.method];
    if (!handler) {
      transport.send(
        encodeLine(
          failure(message.message.id, {
            code: ERROR_CODES.METHOD_NOT_FOUND,
            message: message.message.method,
          }),
        ),
      );
      return;
    }
    const result = handler(message.message);
    if (result !== NO_REPLY) transport.send(encodeLine(success(message.message.id, result)));
  });
  return {
    received,
    notify(method: string, params: Record<string, unknown>) {
      transport.send(encodeLine({ jsonrpc: '2.0', method, params }));
    },
  };
}

export const NO_REPLY = Symbol('no reply');

export const INITIALIZE: Handler = () => ({
  protocolVersion: 7,
  server: { name: 'rucher', version: '0.4.0' },
});

export const STATUS = {
  version: '0.4.0',
  protocolVersion: 7,
  pid: 4242,
  startedAt: '2026-12-05T09:00:00.000Z',
  socketPath: '/run/user/1000/rucher/server.sock',
  clients: 1,
  runners: 0,
  sessions: [],
  logPath: '/home/me/.local/state/rucher/server.log',
  mcp: null,
  harness: null,
  compact: false,
  harnesses: [],
};
