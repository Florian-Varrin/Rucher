import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  type Carnet,
  type CommandRequest,
  createWorkspace,
  globalConfigPath,
  openCarnetStore,
  prepareServerNew,
} from '@rucher/core';
import type { Level, RoomView } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { type MachineMonitor, type MachineUse, rucherPaths } from '@rucher/system';
import type { HeavyTicket } from '../src/heavy-commands.ts';
import { startServer } from '../src/index.ts';
import { machineUse } from '../src/machine-use.ts';
import { Room, type RoomContents, type RunningAgent } from '../src/room.ts';
import { fakeHarness, type FakeRunner } from './fake-harness.ts';
import { until } from './until.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.useRealTimers();
});

const GIB = 1024 ** 3;
const READING_MS = 5000;

function home(points: number) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-points-'));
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

// What each agent uses, by id; a machine always calm.
function fakeMachine() {
  const uses = new Map<number, MachineUse>();
  const state: { others?: MachineUse; rucher?: MachineUse; hot: number } = { hot: 0 };
  const listeners = new Set<() => void>();
  const monitor: MachineMonitor = {
    start: () => undefined,
    stop: () => undefined,
    sample: () => Promise.resolve(),
    reading: () => ({
      at: Date.now(),
      cpu: 0.2,
      processors: 16,
      memory: { total: 32 * GIB, available: 20 * GIB },
      sensors: state.hot ? [{ id: 'z', name: 'board', temperature: state.hot, critical: 100 }] : [],
      ...(state.others ? { others: state.others } : {}),
      ...(state.rucher ? { rucher: state.rucher } : {}),
    }),
    heldFor: () => 0,
    // It has been as hot for long.
    aboveFor: (_, level) => (state.hot >= level ? 300_000 : 0),
    track: () => undefined,
    trackCommand: () => undefined,
    usage: () => [],
    useOf: ({ agent }) => (agent === undefined ? undefined : uses.get(agent)),
    commands: () => [],
    onReading(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return { uses, state, monitor, read: () => listeners.forEach((listener) => listener()) };
}

function shared(points: number) {
  const { env } = home(points);
  const store = openCarnetStore({ env });
  cleanups.unshift(() => store.close());
  const journal = store.workspace(null).loadJournal;
  const machine = fakeMachine();
  const clock = { now: Date.now() };
  const server = () => {
    const made = new Room({
      env,
      machine: machine.monitor,
      now: () => clock.now,
      calmMs: 0,
      log: (line) => expect.fail(line),
      journal: () => journal,
      nameOf: (agent) => `a${agent}`,
    });
    cleanups.unshift(() => made.stop());
    return made;
  };
  const room = server();
  const running = new Map<number, RunningAgent>();
  room.running = () => [...running.values()];
  const runs = (id: number, level: Level) => {
    running.set(id, { id, session: 's', name: `a${id}`, level });
    room.begin(id, level);
  };
  const ticket = (id: number, level: Level, more: { paused?: boolean; points?: number } = {}) => ({
    key: String(id),
    owner: { session: 's', agent: id },
    level: () => level,
    since: clock.now,
    boot: false,
    ...more,
    start: () => {
      running.set(id, { id, session: 's', name: `a${id}`, level });
      room.begin(id, level, more.points);
      return Promise.resolve();
    },
    held: () => undefined,
  });
  const started: string[] = [];
  const reasons: string[] = [];
  const command = (key: string, agent?: number, cost = 4): HeavyTicket => {
    const owner = { session: 's', ...(agent === undefined ? {} : { agent }) };
    const row = journal.askCommand({
      session: 's',
      agent: agent ?? null,
      agentName: agent === undefined ? null : `a${agent}`,
      command: 'pnpm test',
      points: cost,
    });
    return { key, owner, command: 'pnpm test', points: cost, since: clock.now, row };
  };
  const ask = (key: string, agent?: number, cost?: number) =>
    room.ask(command(key, agent, cost), {
      start: () => started.push(key),
      held: (reason) => reasons.push(`${key}: ${reason}`),
    });
  // Readings every 5 seconds, for this long.
  const pass = (seconds: number) => {
    for (let at = 0; at < seconds * 1000; at += READING_MS) {
      clock.now += READING_MS;
      room.read();
    }
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {
    room,
    server,
    running,
    runs,
    ticket,
    ask,
    command,
    started,
    reasons,
    pass,
    settle,
    journal,
    clock,
    uses: machine.uses,
    machine: machine.state,
    monitor: machine.monitor,
    env,
  };
}

test('a level 3 agent that only reads comes down to 1 point, and the one that waits starts', () => {
  const { room, runs, ticket, pass, uses, running, journal } = shared(4);
  runs(1, 3);
  uses.set(1, { cpu: 0.05, memory: GIB / 5 });
  room.request(ticket(2, 3));
  room.request(ticket(3, 2));
  pass(110);
  expect(room.heldBy(1)).toBe(4);
  pass(15);
  expect(room.heldBy(1)).toBe(2);
  expect([...running.keys()]).toEqual([1, 3]);
  pass(125);
  expect(room.heldBy(1)).toBe(1);
  const changes = journal.pointsChanges({ of: 1 });
  expect(changes.map(({ from, to }) => [from, to])).toEqual([
    [4, 2],
    [2, 1],
  ]);
  expect(changes[0]).toMatchObject({ agent: { name: 'a1' }, usage: { cpu: 0.05 } });
});

test('a short peak changes nothing, and a load that lasts goes up one step at a time', () => {
  const { room, runs, pass, uses } = shared(8);
  runs(1, 1);
  uses.set(1, { cpu: 12, memory: GIB });
  pass(10);
  uses.set(1, { cpu: 0.1, memory: GIB });
  pass(20);
  expect(room.heldBy(1)).toBe(1);
  uses.set(1, { cpu: 12, memory: GIB });
  const seen = Array.from({ length: 24 }, () => {
    pass(5);
    return room.heldBy(1)!;
  });
  expect([...new Set(seen)]).toEqual([1, 2, 4, 8]);
});

test('points over the total stop nobody, and nothing more starts', () => {
  const { room, runs, ticket, pass, uses, running } = shared(4);
  runs(1, 2);
  runs(2, 2);
  uses.set(1, { cpu: 8, memory: GIB }).set(2, { cpu: 3, memory: GIB });
  pass(70);
  expect(room.heldBy(1)).toBe(4);
  room.request(ticket(3, 1));
  expect([...running.keys()]).toEqual([1, 2]);
});

test('of two suites without room for both, the second waits and then starts by itself', async () => {
  const { room, runs, ask, started, reasons, settle, journal, clock } = shared(8);
  runs(1, 2);
  runs(2, 2);
  ask('one', 1);
  // It gives its own points back at once.
  expect(room.heldBy(1)).toBe(1);
  expect(room.commanding(1)).toBe(true);
  clock.now += 1000;
  ask('two', 2);
  expect(room.heldBy(2)).toBe(1);
  expect(started).toEqual(['one']);
  expect(reasons).toEqual(['two: the room is full']);
  expect(room.commanding(2)).toBe(true);
  room.read();
  room.leave('one');
  await settle();
  expect(started).toEqual(['one', 'two']);
  expect(room.commanding(1)).toBe(false);
  const [wait] = journal.waits();
  expect(wait).toMatchObject({ agent: 2, points: 4, outcome: 'started' });
  expect(wait!.steps[0]!.holders).toMatchObject([
    { kind: 'agent', id: 1, points: 1 },
    { kind: 'agent', id: 2, points: 1 },
    { kind: 'command', name: 'pnpm test', points: 4 },
  ]);
});

test('the command of a session or an orchestrator reserves, and a first one always starts', () => {
  const { room, runs, ticket, ask, started, running } = shared(4);
  runs(1, 3);
  // 100 is an orchestrator: it holds no points of its own.
  ask('lead', 100);
  expect(started).toEqual(['lead']);
  ask('session');
  expect(started).toEqual(['lead']);
  room.request(ticket(2, 1));
  room.end(1);
  running.delete(1);
  room.pump();
  // Its 4 points take the whole room, and the older command goes before the agent.
  expect(started).toEqual(['lead']);
  expect([...running.keys()]).toEqual([]);
});

test('a paused agent and its command count for nothing: neither waits on the other', () => {
  const { room, ticket, ask, command, started, running, clock, reasons } = shared(4);
  room.keep(command('left', 1));
  room.request(ticket(1, 3, { paused: true, points: 4 }), { later: true });
  clock.now += 1000;
  room.pump();
  expect([...running.keys()]).toEqual([1]);

  const other = shared(4);
  other.room.keep(other.command('left', 1));
  other.room.request(other.ticket(1, 3, { paused: true }), { later: true });
  other.ask('new', 2);
  expect(other.started).toEqual(['new']);
  // Once back, its command counts again.
  ask('third', 3);
  expect(started).toEqual([]);
  expect(reasons).toEqual(['third: the room is full']);
});

test('a paused agent starts again with the most of its level and what it held', () => {
  const { room, ticket, running } = shared(8);
  room.request(ticket(1, 1, { paused: true, points: 4 }));
  expect(running.has(1)).toBe(true);
  expect(room.heldBy(1)).toBe(4);
  room.request(ticket(2, 2, { paused: true, points: 1 }));
  expect(room.heldBy(2)).toBe(2);
});

test('an agent that cannot be measured has the points of its level', () => {
  const { room, runs, pass, uses } = shared(8);
  runs(1, 2);
  uses.set(1, { cpu: 9, memory: GIB });
  pass(40);
  expect(room.heldBy(1)).toBe(4);
  uses.delete(1);
  pass(10);
  expect(room.heldBy(1)).toBe(4);
  pass(20);
  expect(room.heldBy(1)).toBe(2);
});

test('a check reserves as a command does, and leaves its agent alone', async () => {
  const { room, runs, ask, started, journal, settle } = shared(8);
  runs(1, 3);
  let end!: () => void;
  const checked = room.check(
    {
      key: 'check:1',
      owner: { session: 's', agent: 1 },
      command: 'pnpm check',
      points: 4,
      check: 'apply',
    },
    new AbortController().signal,
    () => new Promise<void>((resolve) => (end = resolve)),
    () => undefined,
  );
  expect(room.commanding(1)).toBe(false);
  expect(room.heldBy(1)).toBe(4);
  expect(room.contents().commands).toMatchObject([{ key: 'check:1', check: 'apply' }]);
  ask('suite', 2);
  expect(started).toEqual([]);
  end();
  await checked;
  await settle();
  expect(started).toEqual(['suite']);
  expect(journal.commands()[0]).toMatchObject({ command: 'pnpm check', points: 4 });
  expect(journal.commands()[0]!.endedAt).not.toBeNull();
});

test('a check that waits starts by hand as a command does', async () => {
  const { room, ask, settle } = shared(4);
  ask('suite');
  const held: (string | undefined)[] = [];
  let ran = false;
  const checked = room.check(
    {
      key: 'check:1',
      owner: { session: 's', agent: 1 },
      command: 'pnpm check',
      points: 4,
      check: 'apply',
    },
    new AbortController().signal,
    () => Promise.resolve(void (ran = true)),
    (reason) => held.push(reason),
  );
  await settle();
  expect(ran).toBe(false);
  expect(room.force('check:1')).toMatchObject({ owner: { agent: 1 }, check: 'apply' });
  await checked;
  expect(ran).toBe(true);
  expect(held).toEqual(['the room is full', undefined]);
});

test('what the room holds is read at once, and told only when it changes', async () => {
  const { room, runs, ticket, ask, pass, settle, uses, clock } = shared(8);
  const told: RoomContents[] = [];
  room.changed = (contents) => told.push(contents);
  runs(1, 3);
  uses.set(1, { cpu: 1, memory: GIB });
  const at = clock.now;
  ask('one', 1);
  room.request(ticket(2, 4));
  room.request(ticket(3, 1, { paused: true, points: 2 }), { later: true });
  clock.now += 1000;
  ask('two');
  await settle();
  expect(told).toHaveLength(1);
  const [started] = told;
  expect(started).toEqual(room.contents());
  expect(started).toMatchObject({
    used: 5,
    agents: [{ id: 1, now: 1, start: 4, why: 'command' }],
    waits: [
      { id: 3, points: 2, reason: 'a heavy command goes first' },
      { id: 2, points: 8, reason: 'a heavy command goes first' },
    ],
    commands: [
      { key: 'one', points: 4, state: 'running', askedAt: at, startedAt: at },
      { key: 'two', points: 4, state: 'waiting', askedAt: at + 1000, reason: 'the room is full' },
    ],
  });
  expect(started!.commands[1]).not.toHaveProperty('startedAt');
  pass(20);
  await settle();
  expect(told).toHaveLength(1);
  uses.set(1, { cpu: 3.5, memory: GIB });
  pass(40);
  await settle();
  expect(told).toHaveLength(2);
  expect(told[1]!.agents[0]).toEqual({
    id: 1,
    name: 'a1',
    session: 's',
    now: 2,
    start: 4,
    why: 'cpu',
  });
});

test('the running command of a paused agent leaves the list and the points used', () => {
  const { room, ticket, command } = shared(4);
  room.keep(command('left', 1));
  expect(room.contents()).toMatchObject({ used: 4, commands: [{ key: 'left' }] });
  room.request(ticket(1, 3, { paused: true }), { later: true });
  expect(room.contents()).toMatchObject({ used: 0, waits: [{ id: 1 }], commands: [] });
});

test('a waiting command is started by hand without room, once', () => {
  const { room, ask, started, journal } = shared(4);
  ask('one', 1);
  ask('two', 2);
  expect(room.force('two')?.owner).toEqual({ session: 's', agent: 2 });
  expect(started).toEqual(['one', 'two']);
  expect(room.contents().used).toBe(8);
  expect(room.force('two')).toBeUndefined();
  expect(journal.waits()[0]).toMatchObject({ agent: 2, outcome: 'forced' });
});

test('a wait goes on under the next server, and what nobody waits for any more is lost', () => {
  const { room, server, runs, ticket, ask, journal, pass } = shared(4);
  runs(1, 3);
  ask('running', 1);
  ask('gone', 1);
  room.request(ticket(2, 1));
  pass(10);
  room.stop();
  // The next server puts the agent back in the queue.
  room.drop('2');
  expect(journal.openWaits()).toHaveLength(2);
  const next = server();
  next.running = room.running;
  next.request(ticket(2, 1), { later: true });
  next.recoverWaits();
  expect(journal.openWaits().map(({ agent, command }) => [agent, command])).toEqual([[2, null]]);
  expect(journal.waits().map(({ outcome }) => outcome)).toEqual(['lost', null]);
});

test('the real use is told for each that holds room, without what is not measured', () => {
  const { room, runs, machine, monitor, uses } = shared(8);
  runs(1, 1);
  runs(2, 1);
  uses.set(1, { cpu: 2, memory: GIB });
  const unsplit = machineUse(monitor, room.contents());
  expect(unsplit.processors).toEqual({ total: 16, used: 0.2 * 16 });
  expect(unsplit.memory).toEqual({ total: 32 * GIB, used: 12 * GIB });
  expect(unsplit.agents).toEqual([{ id: 1, processors: 2, memory: GIB }, { id: 2 }]);

  machine.others = { cpu: 1, memory: 4 * GIB };
  machine.rucher = { cpu: 2, memory: 2 * GIB };
  const split = machineUse(monitor, room.contents());
  expect(split.processors).toMatchObject({ rucher: 2, others: 1 });
  expect(split.memory).toMatchObject({ rucher: 2 * GIB, others: 4 * GIB });
});

test('a running command is measured, a waiting one is not listed', () => {
  const { room, ask, monitor } = shared(8);
  ask('s-main/one', undefined, 8);
  ask('s-main/two', undefined, 8);
  const measured = {
    ...monitor,
    commands: () => [{ mark: 'one', owner: { session: 's' }, cpu: 3, memory: GIB, processes: [] }],
  };
  expect(machineUse(measured, room.contents()).commands).toEqual([
    { id: 's-main/one', processors: 3, memory: GIB },
  ]);
  const unlisted = {
    ...measured,
    reading: () => ({ ...monitor.reading()!, unlisted: true as const }),
  };
  expect(machineUse(unlisted, room.contents()).commands).toEqual([{ id: 's-main/one' }]);
});

test('what holds room only to wait for the human is marked', () => {
  const { room, runs } = shared(8);
  runs(1, 3);
  runs(2, 1);
  room.idle = () => [{ id: 1, name: 'a1' }];
  expect(room.contents().agents.map(({ forHuman }) => forHuman)).toEqual([true, undefined]);
});

test('other programs lower the total with its reason, stop nobody, and it comes back', () => {
  const { room, runs, running, ticket, pass, machine, journal } = shared(8);
  runs(1, 3);
  // 8 points by processor as by memory: 3 are left.
  machine.others = { cpu: 10, memory: GIB };
  pass(55);
  expect(room.contents()).toMatchObject({ total: 8, limit: 8 });
  expect(room.contents()).not.toHaveProperty('lowered');
  pass(10);
  expect(room.contents()).toMatchObject({ used: 4, total: 3, limit: 8 });
  expect(room.contents().lowered).toEqual({ others: 'cpu' });
  room.request(ticket(2, 1));
  expect([...running.keys()]).toEqual([1]);
  machine.others = { cpu: 0.2, memory: GIB };
  // 1 point for every 3 calm minutes: at 5, there is room for the other.
  pass(5 * 60);
  expect([...running.keys()]).toEqual([1]);
  pass(65);
  expect(room.contents().total).toBe(5);
  expect([...running.keys()]).toEqual([1, 2]);
  pass(60 * 60);
  expect(room.contents()).toMatchObject({ total: 8, limit: 8 });
  expect(room.contents()).not.toHaveProperty('lowered');
  const changes = journal.pointsChanges({ of: 'total' });
  expect(changes.map(({ agent, from, to, cause }) => [agent, from, to, cause])).toEqual([
    [null, 8, 3, 'cpu'],
    ...[3, 4, 5, 6, 7].map((from) => [null, from, from + 1, 'calm']),
  ]);
  expect(changes[0]!.usage).toEqual({ cpu: 10, memory: GIB });
});

test('a load of the agents alone lowers nothing, unless the machine gets hot', () => {
  const { room, runs, pass, uses, machine, journal } = shared(8);
  runs(1, 4);
  uses.set(1, { cpu: 16, memory: 20 * GIB });
  machine.others = { cpu: 0.2, memory: GIB };
  pass(10 * 60);
  expect(room.contents().total).toBe(8);
  // 8 °C under its critical point.
  machine.hot = 93;
  pass(5);
  expect(room.contents()).toMatchObject({ total: 6, lowered: { heat: true } });
  machine.hot = 97;
  pass(5);
  expect(room.contents().total).toBe(4);
  expect(journal.pointsChanges({ of: 'total' }).map(({ cause }) => cause)).toEqual([
    'heat',
    'heat',
  ]);
});

test('a total that heat lowered is still lowered under the next server', () => {
  const { room, server, pass, machine, clock } = shared(8);
  machine.others = { cpu: 0.2, memory: GIB };
  machine.hot = 93;
  pass(5);
  machine.hot = 0;
  room.stop();
  const next = server();
  expect(next.contents()).toMatchObject({ total: 6, lowered: { heat: true } });
  const calm = (minutes: number) => {
    for (let at = 0; at < minutes * 60_000; at += READING_MS) {
      clock.now += READING_MS;
      next.read();
    }
    return next.contents().total;
  };
  expect(calm(2)).toBe(6);
  expect(calm(2)).toBe(7);
  expect(calm(3)).toBe(8);
});

test('an agent that waits while its own command runs needs 1 point', () => {
  const { room, runs, ticket, command, running } = shared(8);
  room.keep(command('suite', 1));
  runs(2, 2);
  runs(3, 1);
  // 1 point is left.
  room.request(ticket(4, 2));
  expect(room.contents().waits).toMatchObject([{ id: 4, points: 2 }]);
  expect(room.fits(2)).toBe(false);
  expect(room.fits(2, 1)).toBe(true);
  room.drop('4');
  room.request(ticket(1, 2));
  expect(running.has(1)).toBe(true);
  expect(room.heldBy(1)).toBe(1);
});

test('an agent larger than the total starts once it is alone', () => {
  const { room, runs, running, ticket, pass, machine } = shared(8);
  runs(1, 1);
  machine.others = { cpu: 16, memory: GIB };
  pass(65);
  expect(room.contents().total).toBe(2);
  room.request(ticket(2, 4));
  expect([...running.keys()]).toEqual([1]);
  running.delete(1);
  room.end(1);
  room.pump();
  expect([...running.keys()]).toEqual([2]);
});

test('a new limit in the config counts without waiting for a reading', () => {
  const { room, env, pass, journal } = shared(8);
  pass(5);
  const config = globalConfigPath(rucherPaths(env).config);
  writeFileSync(config, JSON.stringify({ machine: { points: 10 } }));
  expect(room.contents()).toMatchObject({ total: 10, limit: 10 });
  pass(5);
  expect(journal.pointsChanges({ of: 'total' })).toMatchObject([
    { from: 8, to: 10, cause: 'limit' },
  ]);
});

async function serve(
  points: number,
  given = home(points),
  machine = fakeMachine(),
  { tells = false } = {},
) {
  const { root, env } = given;
  const harness = fakeHarness();
  harness.capabilities.tellsCommandEnd = tells;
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
    resumeCut: false,
    machine: machine.monitor,
    log: { path: join(root, 'server.log'), write: () => undefined },
  });
  cleanups.unshift(() => server.stop());
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const inCarnet = <T>(run: (carnet: Carnet) => T): T => {
    const store = openCarnetStore({ env });
    try {
      return run(store.workspace('shop'));
    } finally {
      store.close();
    }
  };
  const session = (name: string) =>
    inCarnet(
      (carnet) =>
        prepareServerNew(carnet, { kind: 'active', name, harness: 'claude-code', env }).session.id,
    );
  const launch = async (of: string, name: string, level: Level) => {
    const { agent } = await client.request('agent.create', {
      session: of,
      name,
      task: `Look at ${name}`,
      kind: 'research',
      mode: 'cold',
      mission: 'Look.',
      level,
    });
    return agent.id;
  };
  const runnerOf = (id: number) => harness.runners.findLast((one) => one.opts.agent?.id === id);
  const main = () => harness.runners.findLast((one) => !one.opts.agent);
  return { given, server, client, machine, inCarnet, session, launch, runnerOf, main };
}

// What `rucher run` writes, from inside a conversation.
function asking(runner: FakeRunner, command = 'pnpm test') {
  const { writable } = runner.opts.commands!;
  const id = randomUUID();
  let beat = 0;
  const say = (state: CommandRequest['state'], exitCode: number | null = 0) =>
    writeFileSync(
      join(writable, `${id}.json`),
      JSON.stringify({ state, command, beat: ++beat, exitCode }),
    );
  say('asking');
  return say;
}

test('an agent stopped during its command gives back its points and those of the command', async () => {
  const s = await serve(5);
  const cart = s.session('cart');
  const one = await s.launch(cart, 'one', 2);
  asking(s.runnerOf(one)!);
  const open = () => s.inCarnet((carnet) => carnet.loadJournal.openCommands());
  await until(() => open()[0]?.startedAt != null, 'the command started');
  // 1 for the agent, 4 for its command: nothing is left.
  const two = await s.launch(cart, 'two', 3);
  await until(
    () => s.inCarnet((carnet) => carnet.loadJournal.openWaits()).length === 1,
    'the wait',
  );
  expect(s.runnerOf(two)).toBeUndefined();
  await s.client.request('agent.close', { session: cart, agent: 'one' });
  await until(() => s.runnerOf(two) !== undefined, 'the other started');
  expect(open()).toEqual([]);
  expect(await s.client.request('command.start', { key: 'gone' })).toEqual({
    started: false,
    reason: 'it does not wait for room',
  });
});

test('clients are sent the room as it changes, and a waiting command starts by hand', async () => {
  const s = await serve(5);
  const cart = s.session('cart');
  const one = await s.launch(cart, 'one', 2);
  const two = await s.launch(cart, 'two', 2);
  const told: RoomView[] = [];
  s.client.on('room.changed', ({ room }) => void told.push(room));
  const last = () => told.at(-1);
  asking(s.runnerOf(one)!);
  await until(() => last()?.commands[0]?.state === 'running', 'the first command');
  asking(s.runnerOf(two)!);
  await until(() => last()?.commands[1]?.state === 'waiting', 'the second command');
  const reason = 'the room is full';
  expect(last()).toMatchObject({
    used: 6,
    total: 5,
    limit: 5,
    // The machine is worth 8 points.
    text: '75% reserved, nothing free, 25% kept free by your setting',
    shares: { reserved: 75, free: 0, heldBack: 0, keptFree: 25 },
    gauge: { text: 'full', state: 'full', end: 100 },
    agents: [
      { id: one, name: 'one', session: { id: cart, name: 'cart' }, share: 13, now: 1, start: 2 },
      { id: two, now: 1, start: 2, why: 'command' },
    ],
    commands: [
      { session: { id: cart, name: 'cart' }, agent: { id: one, name: 'one' } },
      {
        agent: { id: two, name: 'two' },
        reason,
        text: 'two · heavy · 50% · Waiting for room: another heavy command is running.',
      },
    ],
  });
  expect(last()!.commands[0]).not.toHaveProperty('forceStart');
  expect(last()!.commands[1]!.forceStart!.question).toBe(
    'Start it without waiting? The machine may slow down or get hot.',
  );
  expect((await s.client.request('state.snapshot', {})).room).toEqual(last());
  expect((await s.client.request('server.status', {})).room).toEqual(last());

  const { url, token } = s.runnerOf(one)!.opts.mcp;
  const mcp = new McpClient({ name: 'fake-agent', version: '0.0.0' });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  const listed = JSON.stringify(await mcp.callTool({ name: 'agent_list', arguments: {} }));
  await mcp.close();
  expect(listed).toContain('Room: 75% reserved, nothing free');
  expect(listed).toContain(last()!.commands[1]!.text);

  const before = told.length;
  s.machine.read();
  s.machine.read();
  await s.client.request('server.status', {});
  expect(told).toHaveLength(before);

  const { id } = last()!.commands[1]!;
  s.machine.state.hot = 97;
  s.machine.read();
  await until(() => last()!.commands[1]?.forceStart === undefined, 'nothing to force');
  expect(await s.client.request('command.start', { key: id })).toMatchObject({
    started: false,
    reason: expect.stringContaining('emergency'),
  });
  s.machine.state.hot = 0;
  s.machine.read();
  await until(() => last()!.commands[1]?.forceStart !== undefined, 'offered again');
  expect(await s.client.request('command.start', { key: id })).toMatchObject({
    started: true,
    warning: expect.stringContaining('without room'),
  });
  await until(() => last()!.commands[1]?.state === 'running', 'the forced start');
  expect(last()!.used).toBe(10);
});

test('after a restart a running command is found again, and counted once', async () => {
  const first = await serve(5);
  const cart = first.session('cart');
  const one = await first.launch(cart, 'one', 2);
  const say = asking(first.runnerOf(one)!);
  const waits = () => first.inCarnet((carnet) => carnet.loadJournal.openWaits());
  await until(
    () => first.inCarnet((carnet) => carnet.loadJournal.openCommands())[0]?.startedAt != null,
    'the command started',
  );
  say('running');
  const two = await first.launch(cart, 'two', 2);
  await until(() => waits().length === 1, 'the wait');
  const { id } = waits()[0]!;
  await first.server.stop();

  const second = await serve(5, first.given);
  say('running');
  // Its agent no longer runs: 1 point is free, not the 2 it takes.
  const holders = () => {
    second.machine.read();
    return waits()[0]!.steps.at(-1)!.holders;
  };
  await until(() => holders().length === 1, 'the wait noted by the new server');
  expect(waits().map((wait) => wait.id)).toEqual([id]);
  expect(holders()).toMatchObject([{ kind: 'command', name: 'pnpm test', points: 4 }]);
  expect(second.runnerOf(two)).toBeUndefined();
  say('ended');
  await until(() => second.runnerOf(two) !== undefined, 'the one that waited');
  expect(waits()).toEqual([]);
});

test('the end of a command found again is told, whatever the harness says it tells', async () => {
  const first = await serve(10);
  const cart = first.session('cart');
  const agents = [await first.launch(cart, 'early', 1), await first.launch(cart, 'late', 1)];
  const says = [];
  for (const id of agents) says.push(asking(first.runnerOf(id)!));
  const open = () => first.inCarnet((carnet) => carnet.loadJournal.openCommands());
  await until(() => open().filter((one) => one.startedAt).length === 2, 'both started');
  for (const say of says) say('running');
  await first.server.stop();
  // Before any server sees it.
  says[0]!('ended');

  const second = await serve(10, first.given, fakeMachine(), { tells: true });
  await until(() => open().length === 1, 'the end of the first');
  await second.client.request('agent.resume', { session: cart, agents: ['early', 'late'] });
  const texts = (id: number) => second.runnerOf(id)?.sent.map(({ text }) => text) ?? [];
  const ends = (id: number) => texts(id).filter((text) => text.includes('ended with code 0'));
  await until(() => texts(agents[0]!).length > 0 && texts(agents[1]!).length > 0, 'both back');
  expect(ends(agents[0]!)).toHaveLength(1);
  expect(ends(agents[1]!)).toHaveLength(0);
  says[1]!('ended');
  await until(() => ends(agents[1]!).length === 1, 'the end of the second');
  expect(ends(agents[0]!)).toHaveLength(1);
  expect(open()).toEqual([]);
});

test('a session is told of the end of its command found again, open or not', async () => {
  const first = await serve(10);
  const { session } = await first.client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const open = () => first.inCarnet((carnet) => carnet.loadJournal.openCommands());
  const says = [asking(first.main()!, 'suite 1'), asking(first.main()!, 'suite 2')];
  await until(() => open().filter((one) => one.startedAt).length === 2, 'both started');
  for (const say of says) say('running');
  await first.server.stop();

  const second = await serve(10, first.given, fakeMachine(), { tells: true });
  says[0]!('ended');
  await until(() => open().length === 1, 'the end of the first');
  const queued = () => first.inCarnet((carnet) => carnet.queue.list(session.id));
  // Sent, or kept for it; a message handed to the runner may still be in both.
  const told = (command: string) =>
    new Set(
      [
        ...(second.main()?.sent ?? []).map(({ id, text }) => ({ id, text })),
        ...queued().map(({ id, text }) => ({ id, text })),
      ]
        .filter(({ text }) => text.includes(`\`${command}\` ended with code 0`))
        .map(({ id }) => id),
    ).size;
  // It opens no turn by being opened.
  await until(() => queued().length === 1, 'the first end kept for it');
  expect(told('suite 1')).toBe(1);
  await second.client.request('session.resume', { session: session.id });
  says[1]!('ended');
  await until(() => told('suite 2') === 1, 'the end of the second');
  await until(() => (second.main()?.sent.length ?? 0) > 0, 'an end told once open');
  expect([told('suite 1'), told('suite 2')]).toEqual([1, 1]);
});

test('an agent and a session are told that a restart cut their command, and to run it again', async () => {
  const first = await serve(20);
  const { session } = await first.client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const agents = [
    await first.launch(session.id, 'early', 1),
    await first.launch(session.id, 'late', 1),
  ];
  const says = agents.map((id) => asking(first.runnerOf(id)!));
  says.push(asking(first.main()!, 'suite'));
  const open = () => first.inCarnet((carnet) => carnet.loadJournal.openCommands());
  await until(() => open().filter((one) => one.startedAt).length === 3, 'all started');
  for (const say of says) say('running');
  await first.server.stop();
  says[0]!('ended', null);

  const second = await serve(20, first.given, fakeMachine(), { tells: true });
  await until(() => open().length === 2, 'the end of the first');
  says[2]!('ended', null);
  const queued = () => first.inCarnet((carnet) => carnet.queue.list(session.id));
  await until(() => queued().length === 1, 'the end kept for the session');
  expect(queued()[0]!.text).toContain('`suite` ended without a return code: a restart');
  await second.client.request('agent.resume', { session: session.id, agents: ['early', 'late'] });
  const cut = (id: number) =>
    (second.runnerOf(id)?.sent ?? []).filter(({ text }) => text.includes('run it again with'));
  await until(() => cut(agents[0]!).length === 1, 'the end told as it comes back');
  says[1]!('ended', null);
  await until(() => cut(agents[1]!).length === 1, 'the end told while it is back');
});

test('a hand-in is refused once while a heavy command of the agent runs', async () => {
  const s = await serve(10);
  const cart = s.session('cart');
  const id = await s.launch(cart, 'one', 1);
  const runner = s.runnerOf(id)!;
  const open = () => s.inCarnet((carnet) => carnet.loadJournal.openCommands());
  const { url, token } = runner.opts.mcp;
  const mcp = new McpClient({ name: 'fake-agent', version: '0.0.0' });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  const report = join(s.given.root, 'report.md');
  writeFileSync(report, '# Report\n');
  const handIn = async () =>
    JSON.stringify(
      await mcp.callTool({ name: 'agent_done', arguments: { name: 'one', report_path: report } }),
    );
  const row = () => s.inCarnet((carnet) => carnet.agents.byId(id)!);
  for (const command of ['suite 1', 'suite 2']) asking(runner, command);
  await until(() => open().filter((one) => one.startedAt).length === 2, 'both started');
  const refused = await handIn();
  expect(refused).toContain('still run');
  for (const command of ['suite 1', 'suite 2']) expect(refused).toContain(command);
  expect(row().doneAt).toBeNull();
  expect(await handIn()).not.toContain('still run');
  expect(row().doneAt ?? row().pendingStatus).not.toBeNull();
  await mcp.close();
});
