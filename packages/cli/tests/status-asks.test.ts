import { expect, test, vi } from 'vite-plus/test';
import { roomView } from '@rucher/core';
import type { Client, RoomView } from '@rucher/protocol';
import { statusOnce, statusWatch } from '../src/commands/status.ts';
import { makeCarnet, makeIo, SESSION } from './helpers.ts';
import { LONG } from '../../system/tests/patience.ts';

const server = vi.hoisted(() => ({
  items: [] as { type: string; agent: string | null; title: string }[],
  room: undefined as RoomView | undefined,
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
      request: () => Promise.resolve({ items: server.items, room: server.room }),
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
  server.room = undefined;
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
  await vi.waitFor(() => expect(last()).toContain('asks for permission'), LONG);
  server.items = [];
  await vi.waitFor(() => expect(last()).not.toContain('asks for permission'), LONG);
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
  await vi.waitFor(() => expect(server.open).toBe(1), LONG);

  carnet.sessions.detachServer(SESSION);

  await vi.waitFor(() => expect(server.open).toBe(0), LONG);
  controller.abort();
  await done;
});

test('status shows the room, what each agent holds, and the heavy command of a stopped one', async () => {
  const carnet = served();
  const start = (name: string) =>
    carnet.agents.start(SESSION, { name, task: 't', kind: 'research' }).id;
  const [busy, held, gone] = ['busy', 'held', 'gone'].map(start) as [number, number, number];
  carnet.agents.waitForRoom(held);
  carnet.agents.moveStatus(held, 'running', 'waiting for room: the room is full');
  carnet.agents.markStopped(gone, { kind: 'down', cause: 'stopped by you' });
  server.room = roomView({
    computed: 10,
    used: 8,
    total: 8,
    limit: 10,
    lowered: { heat: true },
    agents: [
      {
        id: busy,
        name: 'busy',
        session: { id: SESSION, name: 'shop' },
        now: 4,
        start: 1,
        why: 'cpu',
      },
    ],
    waits: [{ id: held, points: 2, reason: 'a heavy command goes first' }],
    commands: [
      {
        id: 'c1',
        session: { id: SESSION, name: 'shop' },
        agent: { id: gone, name: 'gone' },
        command: 'pnpm test',
        points: 4,
        state: 'running',
        since: carnet.now().toISOString(),
      },
    ],
  });

  for (const options of [{ session: SESSION }, { all: true }]) {
    const io = makeIo({ columns: 200 });
    await statusOnce(carnet, io, options);
    const text = io.output.join('');
    expect(text).toContain('Room: 80% reserved, nothing free, 20% held back · reduced, it got hot');
    expect(text).toMatch(/busy .*heavy: more processor use · 40% reserved/);
    expect(text).toMatch(/held .*waiting for room — a heavy command/);
    expect(text).not.toContain('the room is full');
    expect(text).not.toMatch(/points?\b|level/);
    expect(text).toMatch(/Heavy commands\n {2}⏳ pnpm test · .*gone · heavy · 40% · running\n/);
  }
});
