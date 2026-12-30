import { expect, test, vi } from 'vite-plus/test';
import type { Client } from '@rucher/protocol';
import { statusOnce, statusWatch } from '../src/commands/status.ts';
import { makeCarnet, makeIo, SESSION } from './helpers.ts';

const server = vi.hoisted(() => ({
  items: [] as { type: string; agent: string | null; title: string }[],
  down: false,
  open: 0,
}));

vi.mock('@rucher/system', async (original) => ({
  ...(await original<typeof import('@rucher/system')>()),
  runningServer: () => ({ pid: process.pid }),
}));

vi.mock('../src/commands/server.ts', () => ({
  askServer: () => {
    if (server.down) return Promise.reject(new Error('timed out'));
    server.open += 1;
    const client = {
      request: () => Promise.resolve({ items: server.items }),
      close: () => {
        server.open -= 1;
      },
    };
    return Promise.resolve(client as unknown as Client);
  },
}));

const permission = { type: 'permission', agent: null, title: 'session asks for permission' };
const question = { type: 'session-question', agent: null, title: 'session asks' };

function served() {
  const { carnet } = makeCarnet();
  carnet.db.exec("UPDATE sessions SET mode = 'server', interface = 'rucher'");
  carnet.sessions.attach(SESSION, { kind: 'server' });
  server.down = false;
  server.items = [];
  server.open = 0;
  return carnet;
}

test('status shows the permissions and questions only the server holds', async () => {
  const carnet = served();
  server.items = [permission, question, { type: 'blocked', agent: null, title: 'not asked' }];

  for (const options of [{ session: SESSION }, { all: true }]) {
    const io = makeIo();
    await statusOnce(carnet, io, options);
    const text = io.output.join('');
    expect(text).toContain('Waiting on you');
    expect(text).toContain('session asks for permission');
    expect(text).toMatch(/session asks\n/);
    expect(text).not.toContain('not asked');
  }
});

test('status says what Carnet holds when the server does not answer', async () => {
  const carnet = served();
  server.items = [permission];
  server.down = true;
  const io = makeIo();

  await statusOnce(carnet, io, { session: SESSION });

  expect(io.output.join('')).not.toContain('asks for permission');
});

test('status --watch repaints as the server starts and stops asking', async () => {
  const carnet = served();
  const io = makeIo();
  const controller = new AbortController();
  const done = statusWatch(carnet, io, {
    session: SESSION,
    intervalMilliseconds: 5,
    signal: controller.signal,
  });
  const last = () => io.output.findLast((text) => text.includes('\x1b[2J'))!;
  server.items = [permission];
  await vi.waitFor(() => expect(last()).toContain('asks for permission'));
  server.items = [];
  await vi.waitFor(() => expect(last()).not.toContain('asks for permission'));
  controller.abort();
  await done;
});

test('status --watch lets the server go once it holds no session shown', async () => {
  const carnet = served();
  const controller = new AbortController();
  const done = statusWatch(carnet, makeIo(), {
    session: SESSION,
    intervalMilliseconds: 5,
    signal: controller.signal,
  });
  await vi.waitFor(() => expect(server.open).toBe(1));

  carnet.sessions.detachServer(SESSION);

  await vi.waitFor(() => expect(server.open).toBe(0));
  controller.abort();
  await done;
});
