import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import {
  type Carnet,
  createWorkspace,
  globalConfigPath,
  openCarnetStore,
  prepareServerNew,
} from '@rucher/core';
import { connectOrSpawn } from '@rucher/protocol/node';
import { type MachineMonitor, rucherPaths } from '@rucher/system';
import { startServer } from '../src/index.ts';
import { Room } from '../src/room.ts';
import { fakeHarness } from './fake-harness.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

// Room for two light agents.
function home(points = 2) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-room-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  mkdirSync(join(root, 'repos', 'shop-api'), { recursive: true });
  createWorkspace('shop', { repos: [join(root, 'repos', 'shop-api')], env });
  const config = globalConfigPath(rucherPaths(env).config);
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, JSON.stringify({ machine: { points } }));
  return { root, env };
}

function inCarnet<T>(env: NodeJS.ProcessEnv, run: (carnet: Carnet) => T): T {
  const store = openCarnetStore({ env });
  try {
    return run(store.workspace('shop'));
  } finally {
    store.close();
  }
}

function held(env: NodeJS.ProcessEnv, name: string) {
  return inCarnet(env, (carnet) => {
    const { session } = prepareServerNew(carnet, {
      kind: 'active',
      name,
      harness: 'claude-code',
      env,
    });
    return session.id;
  });
}

const agentOf = (env: NodeJS.ProcessEnv, session: string, name: string) =>
  inCarnet(env, (carnet) => carnet.agents.require(session, name));

function fakeMachine() {
  const machine = { available: 50, near: 0 };
  const monitor: MachineMonitor = {
    start: () => undefined,
    stop: () => undefined,
    sample: () => Promise.resolve(),
    reading: () => ({
      at: Date.now(),
      processors: 8,
      memory: { total: 100, available: machine.available },
      sensors: [{ id: 'z', name: 'board', temperature: machine.near ? 88 : 40, critical: 90 }],
    }),
    heldFor: () => 0,
    aboveFor: () => machine.near,
    track: () => undefined,
    usage: () => [],
    onReading: () => () => undefined,
  };
  return { machine, monitor };
}

async function serve(root: string, env: NodeJS.ProcessEnv, monitor = fakeMachine().monitor) {
  const harness = fakeHarness();
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => harness,
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    closeTimeoutMs: 1_000,
    aliveMs: 30,
    machine: monitor,
    log: { path: join(root, 'server.log'), write: () => undefined },
  });
  cleanups.unshift(() => server.stop());
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const launch = (session: string, name: string) =>
    client.request('agent.create', {
      session,
      name,
      task: `Look at ${name}`,
      kind: 'research',
      mode: 'cold',
      mission: 'Look.',
    });
  // The agents whose process was made, in order.
  const started = () =>
    harness.runners.flatMap((runner) =>
      runner.opts.agent
        ? [inCarnet(env, (carnet) => carnet.agents.byId(runner.opts.agent!.id)!.name)]
        : [],
    );
  return { harness, server, client, launch, started };
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 100));

test('two sessions share the room: what has none waits, says why, and starts once freed', async () => {
  const { root, env } = home();
  const cart = held(env, 'cart');
  const search = held(env, 'search');
  const { client, launch, started } = await serve(root, env);
  await launch(cart, 'one');
  await launch(search, 'two');
  await launch(search, 'three');
  await launch(cart, 'four');
  await until(() => started().length === 2, 'two agents');
  await pause();
  expect(started()).toEqual(['one', 'two']);
  const three = agentOf(env, search, 'three');
  expect(three.waitingForRoomSince).not.toBeNull();
  // Those at work ended their turn: they hold the room until the human answers them.
  await until(
    () => agentOf(env, search, 'three').note!.includes('one, two wait for you'),
    'who holds the room',
  );
  expect(three.stopped).toBeNull();
  const lines = inCarnet(env, (carnet) => carnet.mainContext.pending(search));
  expect(lines.filter((line) => line.kind === 'agent.waiting')).toHaveLength(1);

  await client.request('agent.close', { session: cart, agent: 'one' });
  await until(() => started().length === 3, 'the oldest one waiting');
  await pause();
  expect(started()).toEqual(['one', 'two', 'three']);
  const resumed = agentOf(env, search, 'three');
  expect(resumed.waitingForRoomSince).toBeNull();
  expect(resumed.note ?? '').not.toContain('waiting for room');
});

test('nothing starts while a limit is close, and it does once the limit lifts', async () => {
  const { root, env } = home();
  const cart = held(env, 'cart');
  const { machine, monitor } = fakeMachine();
  machine.available = 10;
  const { launch, started } = await serve(root, env, monitor);
  await launch(cart, 'one');
  await pause();
  expect(started()).toEqual([]);
  expect(agentOf(env, cart, 'one').note).toBe('waiting for room: memory is low');
  machine.available = 50;
  await until(() => started().length === 1, 'the waiting agent');
});

test('a waiting agent is started by hand with a warning, but not during the brake', async () => {
  const { root, env } = home(1);
  const cart = held(env, 'cart');
  const { machine, monitor } = fakeMachine();
  const { client, launch, started } = await serve(root, env, monitor);
  await launch(cart, 'one');
  await launch(cart, 'two');
  await until(() => started().length === 1, 'one agent');

  const force = () =>
    client.request('agent.resume', { session: cart, agents: ['two'], force: true });
  const offered = async () => {
    const { workspaces } = await client.request('state.snapshot', {});
    const agents = workspaces[0]!.sessions.flatMap((view) => view.agents);
    return agents.find((agent) => agent.name === 'two')!.forceStart?.question;
  };
  expect(await offered()).toContain('waits for room (level');
  expect(await client.request('agent.resume', { session: cart, agents: ['two'] })).toEqual({
    agents: [
      {
        session: cart,
        agent: 'two',
        started: false,
        waiting: true,
        reason: expect.stringContaining('waiting for room: the room is full'),
      },
    ],
  });
  machine.near = 120_000;
  expect(await offered()).toBeUndefined();
  expect((await force()).agents[0]).toMatchObject({
    started: false,
    reason: 'the machine is at an emergency level: board is too hot',
  });
  machine.near = 0;
  expect((await force()).agents[0]).toMatchObject({
    started: true,
    warning: expect.stringContaining('without room'),
  });
  expect(started()).toEqual(['one', 'two']);
});

test('the queue is kept through a restart, in its order', async () => {
  const { root, env } = home(1);
  const cart = held(env, 'cart');
  const first = await serve(root, env);
  await first.launch(cart, 'one');
  await first.launch(cart, 'two');
  await first.launch(cart, 'three');
  await until(() => first.started().length === 1, 'one agent');
  const since = agentOf(env, cart, 'two').waitingForRoomSince;
  first.client.close();
  await first.server.stop();
  expect(agentOf(env, cart, 'two')).toMatchObject({ waitingForRoomSince: since, stopped: null });

  const second = await serve(root, env);
  await until(() => second.started().length === 1, 'the oldest one waiting');
  await pause();
  expect(second.started()).toEqual(['two']);
  expect(agentOf(env, cart, 'three').waitingForRoomSince).not.toBeNull();
  // Resumed by the server, behind those already waiting.
  expect(agentOf(env, cart, 'one').waitingForRoomSince).not.toBeNull();
});

test('resume all starts what has room and leaves the rest queued', async () => {
  const { root, env } = home();
  const cart = held(env, 'cart');
  inCarnet(env, (carnet) => {
    carnet.sessions.attach(cart, { kind: 'server' });
    for (const name of ['one', 'two', 'three']) {
      const { agent } = carnet.agents.create(cart, {
        name,
        task: 't',
        kind: 'research',
        cold: true,
        mission: 'Look.',
      });
      carnet.agents.setHarnessRef(agent.id, `ref-${name}`);
    }
  });
  const { client, started } = await serve(root, env);
  const { agents } = await client.request('agent.resume', {});
  expect(agents.map(({ started, waiting }) => ({ started, waiting }))).toEqual([
    { started: true, waiting: undefined },
    { started: true, waiting: undefined },
    { started: false, waiting: true },
  ]);
  await client.request('agent.close', { session: cart, agent: 'one' });
  await until(() => started().length === 3, 'the third');
});

test('a check waits for room, takes it while it runs, and ends at once when aborted', async () => {
  const { env } = home(4);
  const { machine, monitor } = fakeMachine();
  const room = new Room({ env, machine: monitor, log: () => undefined });
  const reasons: (string | undefined)[] = [];
  const stop = new AbortController();
  const check = (key: string) =>
    room.check(
      key,
      stop.signal,
      () => Promise.resolve(room.fits(1)),
      (reason) => reasons.push(reason),
    );
  // It takes the whole room of 4 points.
  expect(await check('a')).toBe(false);
  machine.available = 10;
  const waiting = check('b');
  expect(reasons).toEqual(['memory is low']);
  machine.available = 50;
  room.pump();
  await waiting;
  expect(reasons).toEqual(['memory is low', undefined]);
  machine.available = 10;
  const aborted = check('c');
  stop.abort();
  await aborted;
});

test('an emergency shorter than the close limit holds every start back', async () => {
  const { root, env } = home();
  const cart = held(env, 'cart');
  const { machine, monitor } = fakeMachine();
  // Past the 20 seconds of the brake, short of the 60 of the close limit.
  machine.near = 30_000;
  const { client, launch, started } = await serve(root, env, monitor);
  await launch(cart, 'one');
  await pause();
  expect(started()).toEqual([]);
  const forced = await client.request('agent.resume', {
    session: cart,
    agents: ['one'],
    force: true,
  });
  expect(forced.agents[0]!.started).toBe(false);
  expect(started()).toEqual([]);
});

test('what was sent to a waiting agent is given back after a restart', async () => {
  const { root, env } = home(1);
  const cart = held(env, 'cart');
  inCarnet(env, (carnet) => {
    carnet.sessions.attach(cart, { kind: 'server' });
    for (const name of ['down', 'other']) {
      const { agent } = carnet.agents.create(cart, {
        name,
        task: 't',
        kind: 'research',
        cold: true,
        mission: 'Look.',
      });
      carnet.agents.setHarnessRef(agent.id, `ref-${name}`);
    }
  });
  const say = (client: Awaited<ReturnType<typeof serve>>['client'], name: string, text: string) =>
    client.request('chat.send', {
      session: cart,
      target: { to: 'agent', name },
      text,
      messageId: randomUUID(),
    });
  const first = await serve(root, env);
  await first.client.request('agent.resume', {});
  await first.launch(cart, 'fresh');
  await say(first.client, 'other', 'USE REDIS');
  await say(first.client, 'fresh', 'USE MEMCACHED');
  first.client.close();
  await first.server.stop();

  const second = await serve(root, env);
  const heard = (name: string) => {
    const id = agentOf(env, cart, name).id;
    return second.harness.runners
      .filter((runner) => runner.opts.agent?.id === id)
      .flatMap((runner) => runner.sent.map((input) => input.text))
      .join('\n');
  };
  await until(() => second.started().length === 1, 'the oldest one waiting');
  await until(() => heard('other').includes('USE REDIS'), 'the message of the resumed one');
  // Its cause is kept with it.
  expect(heard('other')).toContain('You were cut off: server restarted');
  await second.client.request('agent.close', { session: cart, agent: 'other' });
  await until(() => heard('fresh').includes('USE MEMCACHED'), 'the message of the new one');
  expect(heard('fresh')).toContain('You are agent `fresh`');
});

test('an override for a sensor that does not exist, or in the wrong order, is said once', () => {
  const root = mkdtempSync(join(tmpdir(), 'rucher-sensors-'));
  const env: NodeJS.ProcessEnv = { RUCHER_HOME: root, HOME: root };
  const config = globalConfigPath(rucherPaths(env).config);
  mkdirSync(dirname(config), { recursive: true });
  const sensors = { nowhere: { brake: 80 }, board: { brake: 70 } };
  writeFileSync(config, JSON.stringify({ machine: { sensors } }));
  const machine = {
    reading: () => ({
      at: 0,
      processors: 8,
      memory: { total: 100, available: 50 },
      sensors: [{ id: 'z', name: 'board', temperature: 40, critical: 90 }],
    }),
    aboveFor: () => 0,
    heldFor: () => 0,
  } as unknown as MachineMonitor;
  const lines: string[] = [];
  const room = new Room({ env, machine, log: (line) => lines.push(line) });

  room.fits(1);
  room.fits(1);
  rmSync(root, { recursive: true, force: true });
  expect(lines).toEqual([
    'machine.sensors: no sensor is named nowhere',
    'machine.sensors.board: brake (70 °C) must be above close (82 °C)',
  ]);
});
