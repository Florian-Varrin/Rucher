import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import {
  type Carnet,
  createWorkspace,
  globalConfigPath,
  openCarnetStore,
  pausedContext,
  prepareServerNew,
} from '@rucher/core';
import { connectOrSpawn } from '@rucher/protocol/node';
import {
  freezeProcesses,
  type CommandUsage,
  type MachineMonitor,
  type OwnerUsage,
  processMatches,
  type ProcessRef,
  processStart,
  rucherPaths,
} from '@rucher/system';
import { startServer } from '../src/index.ts';
import { fakeHarness, type FakeRunner } from './fake-harness.ts';
import { until } from './until.ts';

const linux = test.runIf(process.platform === 'linux');
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function home() {
  const root = mkdtempSync(join(tmpdir(), 'rucher-pause-'));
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
  // A pause may follow another at the next reading.
  writeFileSync(config, JSON.stringify({ machine: { points: 8, close: { seconds: 0 } } }));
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

interface Used {
  cpu: number;
  memory: number;
  processes: ProcessRef[];
}

// What the server knows of the machine changes only when it samples it, as on a real one.
function fakeMachine() {
  // `other` names a second sensor, reading as the first.
  const state = { available: 50, temperature: 40, nearFor: 0, other: '' };
  const used = new Map<number, Used>();
  // By mark; a command without agent is the session's own.
  const heavy = new Map<string, Used & { agent?: number }>();
  let commands: CommandUsage[] = [];
  const listeners = new Set<() => void>();
  let seen = { ...state };
  let owners: OwnerUsage[] = [];
  const sample = () => {
    seen = { ...state };
    owners = [...used].flatMap(([agent, { cpu, memory, processes }]) => {
      const alive = processes.filter(({ pid, start }) => processMatches(pid, start));
      return alive.length === 0
        ? []
        : [{ owner: { session: 's', agent }, cpu, memory, processes: alive }];
    });
    commands = [...heavy].map(([mark, { agent, cpu, memory, processes }]) => ({
      mark,
      owner: { session: 's', ...(agent === undefined ? {} : { agent }) },
      cpu,
      memory,
      processes: processes.filter(({ pid, start }) => processMatches(pid, start)),
    }));
    listeners.forEach((listener) => listener());
  };
  const monitor: MachineMonitor = {
    start: () => undefined,
    stop: () => undefined,
    sample: () => Promise.resolve().then(sample),
    reading: () => ({
      at: Date.now(),
      processors: 8,
      memory: { total: 100, available: seen.available },
      sensors: [
        { id: 'z', name: 'board', temperature: seen.temperature, critical: 90 },
        ...(seen.other
          ? [{ id: 'y', name: seen.other, temperature: seen.temperature, critical: 90 }]
          : []),
      ],
    }),
    heldFor: () => 0,
    aboveFor: () => seen.nearFor,
    track: () => undefined,
    usage: () => owners,
    trackCommand: () => {},
    useOf: () => undefined,
    commands: () => commands.filter(({ processes }) => processes.length > 0),
    onReading(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return {
    monitor,
    state,
    used,
    heavy,
    read: sample,
    hot() {
      state.temperature = 88;
      state.nearFor = 60_000;
      sample();
    },
    cool() {
      state.temperature = 40;
      state.nearFor = 0;
      sample();
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

async function serve(
  pause: NonNullable<Parameters<typeof startServer>[0]['pause']> = {},
  { root, env } = home(),
  resumeCut = true,
) {
  const harness = fakeHarness();
  const machine = fakeMachine();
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
    machine: machine.monitor,
    pause: { calmMs: 0, freezeMs: 100, holdMs: 0, ...pause },
    resumeCut,
    log: { path: join(root, 'server.log'), write: () => undefined },
  });
  cleanups.unshift(() => server.stop());
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const session = inCarnet(env, (carnet) => {
    const prepared = prepareServerNew(carnet, {
      kind: 'active',
      name: 'cart',
      harness: 'claude-code',
      env,
    });
    return prepared.session.id;
  });
  const launch = async (name: string, kind = 'research') => {
    const { agent } = await client.request('agent.create', {
      session,
      name,
      task: `Look at ${name}`,
      kind,
      mode: 'cold',
      mission: 'Look.',
    });
    const runners = () => harness.runners.filter((one) => one.opts.agent?.id === agent.id);
    await until(() => (runners()[0]?.sent.length ?? 0) > 0, `${name} briefed`);
    return { id: agent.id, runner: runners()[0]!, runners };
  };
  const agent = (name: string) => inCarnet(env, (carnet) => carnet.agents.require(session, name));
  const lines = (kind: string) =>
    inCarnet(env, (carnet) => carnet.mainContext.list(session)).filter(
      (line) => line.kind === kind,
    );
  return { root, env, server, client, harness, machine, session, launch, agent, lines };
}

function ref(child: ChildProcess): ProcessRef {
  return { pid: child.pid!, start: processStart(child.pid!)! };
}

// A small program that says one line once it is at work.
async function program(script: string, ...args: string[]) {
  const child = spawn(process.execPath, ['-e', script, ...args], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  cleanups.push(() => void child.kill('SIGKILL'));
  const said = await new Promise<string>((resolve) =>
    child.stdout.once('data', (chunk: Buffer) => resolve(chunk.toString().trim())),
  );
  return { child, said, ref: ref(child) };
}

// Writes 20 lines over a second, then ends.
const WRITER = `
const fs = require('node:fs');
let n = 0;
const file = process.argv[1];
fs.writeFileSync(file, '');
console.log('writing');
const timer = setInterval(() => {
  fs.appendFileSync(file, 'line\\n');
  if (++n === 20) clearInterval(timer);
}, 40);`;
const WHOLE = 'line\n'.repeat(20);

const LISTENER = `
const server = require('node:net').createServer().listen(0, '127.0.0.1', () =>
  process.stdout.write(String(server.address().port)));`;

const IDLE = `setInterval(() => {}, 1000); console.log('up');`;

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

const stopped = (pid: number) => /\) T /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));

function report(runner: FakeRunner, status: 'started' | 'done'): void {
  // A fake agent ends its turn at once: one with a call running is in a turn.
  if (status === 'started') runner.report({ type: 'activity', activity: 'working' });
  runner.report({
    type: 'tool',
    id: 'call-1',
    name: 'Bash',
    line: 'write',
    category: 'run',
    raw: null,
    status,
  });
}

linux('a close limit pauses the costliest agent once its write is whole', async () => {
  const { root, client, session, machine, launch, agent, lines } = await serve();
  const small = await launch('small');
  const big = await launch('big');
  const file = join(root, 'out.txt');
  const writer = await program(WRITER, file);
  const listener = await program(LISTENER);
  const other = await program(IDLE);
  const port = Number(listener.said);
  machine.used.set(small.id, { cpu: 0.5, memory: 0, processes: [other.ref] });
  machine.used.set(big.id, { cpu: 3, memory: 0, processes: [writer.ref, listener.ref] });
  expect(await portFree(port)).toBe(false);
  report(big.runner, 'started');
  await settle();

  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  // Within 8 °C, not 4: close, no emergency.
  machine.read();
  writer.child.once('exit', () => report(big.runner, 'done'));
  await settle();
  expect(big.runner.closed).toBe(false);
  await until(() => agent('big').stopped?.kind === 'paused', 'the pause');
  await until(() => big.runner.closed && writer.child.exitCode === 0, 'its end');
  expect(readFileSync(file, 'utf8')).toBe(WHOLE);
  await until(() => listener.child.signalCode !== null, 'its server ended');
  expect(await portFree(port)).toBe(true);
  expect(agent('big').stopped?.cause).toBe('board 83 °C for 60 s');
  expect(agent('big').status).toBe('running');
  expect(small.runner.closed).toBe(false);
  expect(other.child.signalCode).toBeNull();
  await until(() => lines('agent.paused').length === 1, 'the session told');

  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'big' },
    text: 'one more thing',
  });
  // Calm again, it goes on with its conversation.
  machine.used.clear();
  machine.cool();
  await until(() => big.runners().length === 2, 'the resume');
  const resumed = big.runners()[1]!;
  expect(resumed.resumed).toBe(big.runner.id);
  await until(() => resumed.sent.length > 0, 'what it is told');
  expect(resumed.sent[0]!.text).toContain('You were paused');
  await until(() => resumed.sent.length > 1, 'what was sent meanwhile');
  expect(resumed.sent[1]!.text).toBe('one more thing');
  await until(() => !agent('big').stopped, 'the mark cleared');
  const { actions } = await client.request('chat.history', { session });
  expect(actions!.map((line) => line.text).filter((text) => text.startsWith('Rucher'))).toEqual([
    'Rucher paused',
    'Rucher resumed',
  ]);
});

linux('the brake freezes at once, and thaws once the danger is over', async () => {
  const { root, machine, launch, agent } = await serve({ freezeMs: 300 });
  const one = await launch('one');
  const file = join(root, 'out.txt');
  const writer = await program(WRITER, file);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [writer.ref] });

  machine.hot();
  // Within the reading itself.
  await until(() => stopped(writer.child.pid!), 'frozen');
  const size = readFileSync(file, 'utf8').length;
  await settle();
  expect(readFileSync(file, 'utf8')).toHaveLength(size);

  machine.cool();
  await new Promise((resolve) => setTimeout(resolve, 300));
  machine.read();
  await until(() => writer.child.exitCode === 0, 'the write done');
  expect(readFileSync(file, 'utf8')).toBe(WHOLE);
  expect(agent('one').stopped).toBeNull();
  expect(one.runner.closed).toBe(false);
});

linux('an emergency that lasts pauses them, costliest first, until it is over', async () => {
  const { machine, launch, agent } = await serve({ calmMs: 60_000 });
  const light = await launch('light');
  const heavy = await launch('heavy');
  const first = await program(IDLE);
  const second = await program(IDLE);
  const gb = 1024 ** 3;
  machine.used.set(light.id, { cpu: 0, memory: gb, processes: [first.ref] });
  machine.used.set(heavy.id, { cpu: 0, memory: 3 * gb, processes: [second.ref] });
  report(light.runner, 'started');
  report(heavy.runner, 'started');
  await settle();
  report(light.runner, 'done');
  report(heavy.runner, 'done');

  machine.state.available = 3;
  machine.read();
  await until(() => stopped(first.child.pid!) && stopped(second.child.pid!), 'both frozen');
  second.child.once('exit', () => (machine.state.available = 50));
  await new Promise((resolve) => setTimeout(resolve, 150));
  machine.read();
  await until(() => agent('heavy').stopped?.kind === 'paused', 'the heavy one paused');
  await until(() => second.child.signalCode !== null && !stopped(first.child.pid!), 'the rest');
  expect(agent('heavy').stopped?.cause).toBe('memory is low: 3 % available');
  expect(agent('light').stopped).toBeNull();
  expect(first.child.signalCode).toBeNull();
});

linux('a sensor that keeps the brake on is named once to the session', async () => {
  const { machine, launch, lines } = await serve({ stuckMs: 200 });
  const one = await launch('one');
  const process = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [process.ref] });
  machine.hot();
  await new Promise((resolve) => setTimeout(resolve, 150));
  machine.read();
  await until(() => process.child.signalCode !== null, 'paused');
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    machine.read();
  }
  expect(lines('machine.sensor')).toHaveLength(1);
  expect(lines('machine.sensor')[0]!.data).toMatchObject({ sensor: 'board' });
});

linux('a server leaves nothing frozen, the one before it included', async () => {
  const where = home();
  const left = await program(IDLE);
  const frozen = join(rucherPaths(where.env).state, 'frozen.json');
  mkdirSync(dirname(frozen), { recursive: true });
  expect(freezeProcesses([left.ref])).toHaveLength(1);
  writeFileSync(frozen, JSON.stringify([left.ref]));
  const { server, machine, launch } = await serve({ freezeMs: 60_000 }, where);
  await until(() => !stopped(left.child.pid!), 'thawed at start');

  const one = await launch('one');
  const held = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [held.ref] });
  machine.hot();
  await until(() => stopped(held.child.pid!), 'frozen');
  expect(existsSync(frozen)).toBe(true);
  await server.stop();
  await until(() => !stopped(held.child.pid!), 'thawed at the stop');
  expect(existsSync(frozen)).toBe(false);
});

linux('the brake is not held back by a pause waiting for a call to end', async () => {
  const { machine, launch } = await serve();
  const one = await launch('one');
  const process = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [process.ref] });
  report(one.runner, 'started');
  await settle();
  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await settle();
  expect(one.runner.closed).toBe(false);
  machine.hot();
  await until(() => stopped(process.child.pid!), 'frozen');
});

linux('a paused agent stays paused through a restart, then goes on', async () => {
  const where = home();
  const first = await serve({ calmMs: 60_000, toolWaitMs: 50 }, where);
  const one = await first.launch('one');
  const process = await program(IDLE);
  first.machine.used.set(one.id, { cpu: 0, memory: 1024 ** 3, processes: [process.ref] });
  report(one.runner, 'started');
  await settle();
  first.machine.state.available = 10;
  first.machine.read();
  // The call that never ends is cut once the wait is over.
  await until(() => first.lines('agent.paused').length === 1, 'the pause');
  await first.server.stop();

  const harness = fakeHarness();
  const machine = fakeMachine();
  const server = await startServer({
    env: where.env,
    version: '0.0.0-test',
    harness: () => harness,
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(where.root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    aliveMs: 30,
    machine: machine.monitor,
    pause: { calmMs: 300 },
    log: { path: join(where.root, 'server.log'), write: () => undefined },
  });
  cleanups.unshift(() => server.stop());
  expect(first.agent('one').stopped).toMatchObject({
    kind: 'paused',
    cause: 'memory is low: 10 % available',
  });
  expect(harness.runners.filter((runner) => runner.opts.agent)).toHaveLength(0);
  const resumed = () => harness.runners.find((runner) => runner.opts.agent?.id === one.id);
  await until(() => (resumed()?.sent.length ?? 0) > 0, 'the resume');
  expect(resumed()!.resumed).toBe(one.runner.id);
  expect(resumed()!.sent[0]!.text).toContain('A tool call was cut');
});

const call = (tool: string, args: Record<string, unknown>) =>
  `call ${tool} ${JSON.stringify(args)}`;

// Its report, then the message that makes a fake agent hand it in.
function handIn(root: string, name: string) {
  const report = join(root, `${name}.md`);
  writeFileSync(report, '## For the main\n\n- done\n');
  return { text: call('agent_done', { name, report_path: report }) };
}

linux('near a limit, what a handed in agent left running is not touched', async () => {
  const { root, machine, launch, agent, lines } = await serve();
  const done = await launch('done');
  const busy = await launch('busy');
  await done.runner.send(handIn(root, 'done'));
  await until(() => done.runner.closed, 'the hand in');
  const devServer = await program(IDLE);
  const build = await program(IDLE);
  machine.used.set(done.id, { cpu: 3, memory: 0, processes: [devServer.ref] });
  machine.used.set(busy.id, { cpu: 1, memory: 0, processes: [build.ref] });

  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await until(() => build.child.signalCode !== null, 'the working one paused');
  // Only the costlier one is left: the next readings pass it over.
  for (let i = 0; i < 3; i++) {
    await settle();
    machine.read();
  }
  await settle();
  expect(devServer.child.signalCode).toBeNull();
  expect(stopped(devServer.child.pid!)).toBe(false);
  expect(agent('done').status).toBe('review');
  expect(lines('agent.paused')).toHaveLength(1);
});

linux('an emergency freezes what a handed in agent left, then ends it', async () => {
  const { root, machine, launch, lines } = await serve({ freezeMs: 200 });
  const done = await launch('done');
  await done.runner.send(handIn(root, 'done'));
  await until(() => done.runner.closed, 'the hand in');
  const devServer = await program(IDLE);
  machine.used.set(done.id, { cpu: 3, memory: 0, processes: [devServer.ref] });

  machine.hot();
  await until(() => stopped(devServer.child.pid!), 'frozen');
  await new Promise((resolve) => setTimeout(resolve, 250));
  machine.read();
  await until(() => devServer.child.signalCode !== null, 'ended');
  await until(() => lines('agent.paused').length === 1, 'the session told');
  expect(lines('agent.paused')[0]!.data).toMatchObject({ name: 'done', resumes: false });
});

linux('one that hands in while a near limit pause waits keeps what it left', async () => {
  const { root, machine, launch, agent, lines } = await serve();
  const one = await launch('one');
  const devServer = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [devServer.ref] });
  // A call that does not end holds the pause.
  report(one.runner, 'started');
  await settle();
  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await settle();
  await one.runner.send(handIn(root, 'one'));
  await until(() => one.runner.closed, 'the hand in');
  await settle();
  expect(devServer.child.signalCode).toBeNull();
  expect(agent('one').status).toBe('review');
  expect(lines('agent.paused')).toHaveLength(0);
});

const paused = (lines: { data: unknown }[]) => lines.map((line) => line.data);
const GB = 1024 ** 3;

// Lets `ms` pass, reading the machine all along, as the server's timer does.
async function reading(read: () => void, ms: number): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    read();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

linux('an emergency with nobody worth pausing freezes once, and names the sensor', async () => {
  const { machine, launch, lines } = await serve({ freezeMs: 50, stuckMs: 200 });
  const one = await launch('one');
  const thinking = await program(IDLE);
  machine.used.set(one.id, { cpu: 0.1, memory: 0, processes: [thinking.ref] });
  machine.hot();
  await until(() => stopped(thinking.child.pid!), 'frozen');
  await reading(machine.read, 150);
  let frozen = 0;
  for (let i = 0; i < 30; i++) {
    await reading(machine.read, 10);
    if (stopped(thinking.child.pid!)) frozen += 1;
  }
  expect(frozen).toBe(0);
  expect(thinking.child.signalCode).toBeNull();
  expect(lines('machine.sensor')).toHaveLength(1);
  expect(paused(lines('machine.sensor'))[0]).toMatchObject({ sensor: 'board' });
});

linux('a sensor that cools while agents are frozen gets the costliest paused', async () => {
  const { machine, launch, lines, agent } = await serve({ freezeMs: 100, calmMs: 60_000 });
  const one = await launch('one');
  const build = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [build.ref] });
  // Hot when the agent runs, cool when it is frozen or gone.
  const sensor = () => {
    if (build.child.signalCode === null && !stopped(build.child.pid!)) machine.hot();
    else machine.cool();
  };
  await reading(sensor, 1000);
  expect(build.child.signalCode).not.toBeNull();
  expect(agent('one').stopped?.kind).toBe('paused');
  expect(lines('machine.sensor')).toHaveLength(1);
});

linux('the next agent is judged once the programs of the paused one have ended', async () => {
  const { machine, launch, agent } = await serve({ calmMs: 60_000 });
  const light = await launch('light');
  const heavy = await launch('heavy');
  const first = await program(IDLE);
  const second = await program(IDLE);
  machine.used.set(light.id, { cpu: 0, memory: GB, processes: [first.ref] });
  machine.used.set(heavy.id, { cpu: 0, memory: 3 * GB, processes: [second.ref] });
  // Known to the server at its next sample only.
  second.child.once('exit', () => (machine.state.available = 50));
  machine.state.available = 3;
  machine.read();
  await new Promise((resolve) => setTimeout(resolve, 150));
  machine.read();
  await until(() => second.child.signalCode !== null && !stopped(first.child.pid!), 'the end');
  await settle();
  expect(first.child.signalCode).toBeNull();
  expect(agent('light').stopped).toBeNull();
});

linux('what the agent had not read is sent after it resumes, silent texts too', async () => {
  const { client, session, machine, launch, lines } = await serve();
  const one = await launch('one');
  const build = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [build.ref] });
  report(one.runner, 'started');
  one.runner.holding = true;
  await settle();
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'one' },
    text: 'use postgres instead',
  });
  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await settle();
  report(one.runner, 'done');
  await until(() => lines('agent.paused').length === 1, 'the pause');
  machine.cool();
  await until(() => (one.runners()[1]?.sent.length ?? 0) > 1, 'both sent');
  expect(one.runners()[1]!.sent.map((input) => input.text)).toEqual([
    expect.stringContaining('You were paused'),
    'use postgres instead',
  ]);
});

linux('one stopped by hand is woken by a message, not by the computer', async () => {
  const { client, session, machine, launch, lines, agent } = await serve();
  const one = await launch('one');
  const devServer = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [devServer.ref] });
  report(one.runner, 'started');
  await settle();
  await client.request('chat.interrupt', { session, target: { to: 'agent', name: 'one' } });
  await until(() => !processMatches(devServer.ref.pid, devServer.ref.start), 'its server ended');
  machine.used.clear();
  machine.hot();
  machine.cool();
  await settle();
  expect(one.runners()).toHaveLength(1);
  expect(lines('agent.paused')).toEqual([]);
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'one' },
    text: 'go on',
  });
  await until(() => (one.runners()[1]?.sent.length ?? 0) > 0, 'the message');
  expect(one.runners()[1]!.sent[0]!.text).toContain('You were paused');
  await until(() => !agent('one').stopped, 'the mark cleared');
});

linux('a session closed while its agent is being paused keeps it closed', async () => {
  const { client, session, machine, launch, agent } = await serve();
  const one = await launch('one');
  const build = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [build.ref] });
  report(one.runner, 'started');
  let open!: () => void;
  one.runner.closeGate = new Promise((resolve) => (open = resolve));
  await settle();
  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await settle();
  report(one.runner, 'done');
  await settle();
  const closed = client.request('session.close', { session });
  await settle();
  open();
  await closed;
  machine.cool();
  await reading(machine.read, 200);
  expect(one.runners()).toHaveLength(1);
  expect(agent('one').stopped?.cause).toBe('session closed');
});

linux('a paused agent with no place in the queue is marked down at start', async () => {
  const where = home();
  const first = await serve({}, where);
  await first.launch('one');
  await first.server.stop();
  inCarnet(where.env, (carnet) => {
    const { id } = carnet.agents.require(first.session, 'one');
    carnet.agents.clearStop(id);
    carnet.agents.markStopped(id, { kind: 'paused', cause: 'memory is low' });
  });
  await serve({}, where, false).catch(() => undefined);
  expect(first.agent('one').stopped?.kind).toBe('down');
});

linux(
  'a stop after a pause is told only when the pause line said it goes on by itself',
  async () => {
    const where = home();
    const first = await serve({}, where);
    await first.launch('final');
    await first.launch('back');
    await first.server.stop();
    inCarnet(where.env, (carnet) => {
      for (const name of ['final', 'back']) {
        const agent = carnet.agents.require(first.session, name);
        carnet.agents.clearStop(agent.id);
        carnet.mainContext.dropDown(first.session, agent.id);
        carnet.agents.markStopped(agent.id, { kind: 'paused', cause: 'memory is low' });
        carnet.mainContext.enqueue(
          first.session,
          pausedContext(agent, 'memory is low', name === 'back', name === 'final'),
        );
      }
    });
    await serve({}, where, false).catch(() => undefined);
    expect(first.agent('final').stopped?.kind).toBe('down');
    expect(first.lines('agent.down').map((line) => line.data)).toMatchObject([{ name: 'back' }]);
  },
);

linux('an emergency that ends during a tool call releases the others at once', async () => {
  const { machine, launch, agent } = await serve({ calmMs: 60_000 });
  const slow = await launch('slow');
  const other = await launch('other');
  const first = await program(IDLE);
  const second = await program(IDLE);
  machine.used.set(slow.id, { cpu: 3, memory: 0, processes: [first.ref] });
  machine.used.set(other.id, { cpu: 1, memory: 0, processes: [second.ref] });
  report(slow.runner, 'started');
  await settle();
  machine.hot();
  await new Promise((resolve) => setTimeout(resolve, 150));
  machine.read();
  await until(() => !stopped(first.child.pid!), 'the first thawed for its pause');
  expect(stopped(second.child.pid!)).toBe(true);
  machine.cool();
  await until(() => !stopped(second.child.pid!), 'the other released');
  report(slow.runner, 'done');
  await until(() => agent('slow').stopped?.kind === 'paused', 'the pause');
  await settle();
  expect(second.child.signalCode).toBeNull();
  expect(agent('other').stopped).toBeNull();
});

linux('a hand in during an emergency pause still tells the session what was ended', async () => {
  const { root, machine, launch, lines } = await serve({ freezeMs: 100 });
  const one = await launch('one');
  const devServer = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [devServer.ref] });
  report(one.runner, 'started');
  await settle();
  machine.hot();
  await new Promise((resolve) => setTimeout(resolve, 150));
  machine.read();
  await until(() => !stopped(devServer.child.pid!), 'thawed for its pause');
  await one.runner.send(handIn(root, 'one'));
  await until(() => devServer.child.signalCode !== null, 'ended');
  await until(() => lines('agent.paused').length === 1, 'the session told');
  expect(paused(lines('agent.paused'))[0]).toMatchObject({ name: 'one', resumes: false });
});

linux('a thread cut by an emergency is answered once the agent goes on', async () => {
  const { root, client, session, harness, machine, launch, agent } = await serve({
    calmMs: 100,
    freezeMs: 50,
    toolWaitMs: 50,
  });
  const look = await launch('look', 'plan');
  const report = join(root, 'look.md');
  writeFileSync(report, '## For the main\n\n- done\n');
  const questions = [{ text: 'Which client?', recommendation: 'ioredis' }];
  await look.runner.send({
    text: call('agent_done', { name: 'look', report_path: report, questions }),
  });
  await until(() => look.runner.closed, 'the hand in');
  const { thread } = await client.request('discussion.open', {
    session,
    agent: 'look',
    item: 'question',
    n: 1,
  });
  // The resumed process does not answer yet.
  harness.slowBoot = true;
  await client.request('chat.send', {
    session,
    target: { to: 'thread', id: thread.id },
    text: 'why ioredis?',
  });
  await until(() => look.runners().length === 2, 'the answer begun');
  const build = await program(IDLE);
  machine.used.set(look.id, { cpu: 3, memory: 0, processes: [build.ref] });
  machine.hot();
  await new Promise((resolve) => setTimeout(resolve, 80));
  machine.read();
  await until(() => look.runners()[1]!.closed, 'the pause');
  harness.slowBoot = false;
  machine.used.clear();
  machine.cool();
  await until(() => (look.runners()[2]?.sent.length ?? 0) > 0, 'the resume');
  expect(look.runners()[2]!.sent[0]!.text).toContain('why ioredis?');
  expect(agent('look').status).toBe('discussing');
});

linux('a runner that never gives a message back does not hold the pause', async () => {
  const { client, session, machine, launch, lines } = await serve();
  const one = await launch('one');
  const build = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [build.ref] });
  report(one.runner, 'started');
  one.runner.holding = true;
  one.runner.withdraw = () => new Promise(() => undefined);
  await settle();
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'one' },
    text: 'stop there',
  });
  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await settle();
  report(one.runner, 'done');
  await until(() => lines('agent.paused').length === 1, 'the pause');
  expect(one.runner.closed).toBe(true);
  expect(build.child.signalCode).not.toBeNull();
});

linux('a pause given up for a hand in gives the runner its messages again', async () => {
  const { root, client, session, machine, launch, agent } = await serve();
  const one = await launch('one');
  const build = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [build.ref] });
  report(one.runner, 'started');
  one.runner.holding = true;
  const withdraw = one.runner.withdraw.bind(one.runner);
  let asked = false;
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  one.runner.withdraw = async (id) => {
    const taken = await withdraw(id);
    asked = true;
    await answered;
    return taken;
  };
  await settle();
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'one' },
    text: 'one more thing',
  });
  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await settle();
  report(one.runner, 'done');
  await until(() => asked, 'the message taken back');
  await one.runner.send(handIn(root, 'one'));
  answer();
  await until(() => one.runner.unread.length === 1, 'the message given back');
  expect(one.runner.unread[0]!.text).toBe('one more thing');
  await one.runner.read('prompt');
  await until(() => agent('one').status === 'review' && one.runner.closed, 'the hand in told');
  expect(build.child.signalCode).toBeNull();
});

const never = () => new Promise<never>(() => undefined);

linux('a message read during a pause is not sent again', async () => {
  const { client, session, machine, launch, lines } = await serve();
  const one = await launch('one');
  const build = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [build.ref] });
  report(one.runner, 'started');
  one.runner.holding = true;
  Object.assign(one.runner, { withdraw: undefined });
  const interrupt = one.runner.interrupt.bind(one.runner);
  one.runner.interrupt = async () => {
    await one.runner.read('prompt');
    await settle();
    await interrupt();
  };
  await settle();
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'one' },
    text: 'one more thing',
  });
  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await settle();
  report(one.runner, 'done');
  await until(() => lines('agent.paused').length === 1, 'the pause');
  machine.used.clear();
  machine.cool();
  await until(() => (one.runners()[1]?.sent.length ?? 0) > 0, 'the resume');
  await settle();
  expect(one.runners()[1]!.sent.map((input) => input.text)).toEqual([
    expect.stringContaining('You were paused'),
  ]);
});

linux('a runner is told to keep what a handed in agent left, even in mid-turn', async () => {
  const { root, client, session, launch, agent } = await serve();
  const done = await launch('done');
  const busy = await launch('busy');
  const handed = handIn(root, 'done');
  await done.runner.send({ text: `${handed.text}\nstay` });
  await until(() => agent('done').pendingStatus !== null, 'the hand in');
  report(busy.runner, 'started');
  const dropped = await launch('dropped');
  report(dropped.runner, 'started');
  await client.request('agent.close', { session, agent: 'dropped' });
  expect(dropped.runner.keptProcesses).toBe(false);
  await client.request('session.close', { session });
  expect(done.runner.keptProcesses).toBe(true);
  expect(busy.runner.keptProcesses).toBe(false);
});

linux('a runner that never answers an interrupt or a close does not hold the pause', async () => {
  const { machine, launch, lines } = await serve({ toolWaitMs: 50 });
  const one = await launch('one');
  const build = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [build.ref] });
  report(one.runner, 'started');
  one.runner.interrupt = never;
  one.runner.close = never;
  await settle();
  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await until(() => lines('agent.paused').length === 1, 'the pause');
  expect(build.child.signalCode).not.toBeNull();
});

linux('a start that never ends its brief does not hold the pause', async () => {
  const { client, session, harness, machine, lines, agent } = await serve();
  harness.usageGate = never();
  // The start never ends, so this is never answered.
  void client
    .request('agent.create', {
      session,
      name: 'one',
      task: 'Look',
      kind: 'research',
      mode: 'cold',
      mission: 'Look.',
    })
    .catch(() => undefined);
  await until(() => harness.runners.some((runner) => runner.opts.agent), 'its process');
  const build = await program(IDLE);
  machine.used.set(agent('one').id, { cpu: 3, memory: 0, processes: [build.ref] });
  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await until(() => lines('agent.paused').length === 1, 'the pause');
  expect(build.child.signalCode).not.toBeNull();
});

linux('a message a given up pause cannot give back holds no turn', async () => {
  const { root, client, session, machine, launch, agent } = await serve();
  const one = await launch('one');
  const build = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [build.ref] });
  report(one.runner, 'started');
  one.runner.holding = true;
  const send = one.runner.send.bind(one.runner);
  const withdraw = one.runner.withdraw.bind(one.runner);
  let asked = false;
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  one.runner.withdraw = async (id) => {
    const taken = await withdraw(id);
    asked = true;
    await answered;
    return taken;
  };
  await settle();
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'one' },
    text: 'one more thing',
  });
  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await settle();
  report(one.runner, 'done');
  await until(() => asked, 'the message taken back');
  one.runner.send = never;
  await send(handIn(root, 'one'));
  answer();
  await until(() => agent('one').status === 'review' && one.runner.closed, 'the hand in told');
});

linux('clients are told the machine when what it does changes, never at each reading', async () => {
  const { client, machine, launch } = await serve();
  const one = await launch('one');
  const idle = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [idle.ref] });
  const told: (string | undefined)[] = [];
  client.on('machine.changed', ({ machine: state }) => told.push(state?.text));
  const shown = async () => (await client.request('state.snapshot', {})).machine?.text;
  expect(await shown()).toBeUndefined();

  machine.state.available = 10;
  machine.read();
  machine.read();
  await until(() => told.length === 1, 'the close limit');
  machine.state.available = 9;
  machine.read();
  await settle();
  expect(told).toEqual(['10 % memory available, limit 15']);
  // The value asked for is the latest one.
  expect((await client.request('server.status', {})).machine?.text).toBe(
    '9 % memory available, limit 15',
  );

  machine.state.available = 3;
  machine.read();
  await until(() => told.length === 2, 'the emergency');
  expect(told[1]).toBe('agents frozen · 3 % memory available, limit 6');
  expect(await shown()).toBe(told[1]);

  machine.used.clear();
  machine.state.available = 50;
  await until(() => {
    machine.read();
    return told.length > 2 && told.at(-1) === undefined;
  }, 'calm');
  expect(await shown()).toBeUndefined();
});

linux('a paused agent started by hand is left alone while the limit stays close', async () => {
  const { client, session, machine, launch, agent } = await serve();
  const big = await launch('big');
  const other = await launch('other');
  const offered = async () => {
    const { workspaces } = await client.request('state.snapshot', {});
    const agents = workspaces[0]!.sessions.flatMap((view) => view.agents);
    return agents.find((one) => one.name === 'big')!.forceStart?.question;
  };
  const force = () => client.request('agent.resume', { session, agents: ['big'], force: true });
  const work = async (id: number, cpu: number) => {
    const { ref: started } = await program(IDLE);
    machine.used.set(id, { cpu, memory: 0, processes: [started] });
  };
  const close = () => {
    machine.state.temperature = 83;
    machine.state.nearFor = 60_000;
    machine.read();
  };
  await work(big.id, 3);
  report(big.runner, 'started');
  await settle();
  report(big.runner, 'done');
  close();
  await until(() => agent('big').stopped?.kind === 'paused' && big.runner.closed, 'the pause');

  machine.hot();
  expect(await offered()).toBeUndefined();
  expect((await force()).agents[0]).toMatchObject({ started: false });

  close();
  // The other one runs again a few readings later.
  await expect
    .poll(() => (machine.read(), offered()))
    .toContain('paused to protect this computer: board');
  expect((await force()).agents[0]).toMatchObject({
    started: true,
    warning: expect.stringContaining('without room'),
  });
  await until(() => big.runners().length === 2, 'the resume');
  await work(big.id, 3);
  await work(other.id, 1);
  close();
  await until(() => agent('other').stopped?.kind === 'paused', 'the other one paused');
  close();
  await settle();
  expect(agent('big').stopped).toBeNull();
  expect(big.runners()).toHaveLength(2);

  // Calm once, it follows the rule again.
  machine.cool();
  close();
  await until(() => agent('big').stopped?.kind === 'paused', 'paused again');
});

linux('a value moving across a limit is told once, and calm only once it lasts', async () => {
  const { client, machine } = await serve({ holdMs: 300 });
  const told: (string | undefined)[] = [];
  client.on('machine.changed', ({ machine: state }) => told.push(state?.text));
  const read = (available: number) => {
    machine.state.available = available;
    machine.read();
  };

  for (let i = 0; i < 4; i++) {
    read(14);
    read(16);
  }
  read(14);
  await settle();
  expect(told).toEqual(['14 % memory available, limit 15']);

  // The same across the emergency limit.
  for (let i = 0; i < 4; i++) {
    read(5);
    read(7);
  }
  await settle();
  expect(told).toHaveLength(2);

  read(50);
  await settle();
  expect(told).toHaveLength(2);
  await new Promise((resolve) => setTimeout(resolve, 300));
  read(50);
  await until(() => told.length === 3, 'calm');
  expect(told[2]).toBeUndefined();
});

linux('nothing is started by hand while the brake still holds agents', async () => {
  const { client, session, machine, launch, agent } = await serve({ freezeMs: 60_000 });
  const big = await launch('big');
  const other = await launch('other');
  const first = await program(IDLE);
  const second = await program(IDLE);
  machine.used.set(big.id, { cpu: 3, memory: 0, processes: [first.ref] });
  report(big.runner, 'started');
  await settle();
  report(big.runner, 'done');
  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await until(() => agent('big').stopped?.kind === 'paused' && big.runner.closed, 'the pause');

  machine.used.set(other.id, { cpu: 3, memory: 0, processes: [second.ref] });
  machine.hot();
  await until(() => stopped(second.child.pid!), 'frozen');
  // Under the brake again, the agents still held.
  machine.state.temperature = 84;
  machine.read();
  const { workspaces } = await client.request('state.snapshot', {});
  const rows = workspaces[0]!.sessions.flatMap((view) => view.agents);
  expect(rows.find((one) => one.name === 'big')!.forceStart).toBeUndefined();
  const forced = await client.request('agent.resume', { session, agents: ['big'], force: true });
  expect(forced.agents[0]).toMatchObject({
    started: false,
    reason: 'the machine is at an emergency level: agents are still held',
  });
  expect(big.runners()).toHaveLength(1);
  expect(stopped(second.child.pid!)).toBe(true);
});

linux('an agent started by hand on a calm machine is left alone at the next limit', async () => {
  const { client, session, machine, launch, agent } = await serve({ calmMs: 60_000 });
  const big = await launch('big');
  const other = await launch('other');
  const work = async (id: number, cpu: number) => {
    const { ref: started } = await program(IDLE);
    machine.used.set(id, { cpu, memory: 0, processes: [started] });
  };
  const close = () => {
    machine.state.temperature = 83;
    machine.state.nearFor = 60_000;
    machine.read();
  };
  await work(big.id, 3);
  report(big.runner, 'started');
  await settle();
  report(big.runner, 'done');
  close();
  await until(() => agent('big').stopped?.kind === 'paused' && big.runner.closed, 'the pause');

  machine.cool();
  await client.request('agent.resume', { session, agents: ['big'], force: true });
  await until(() => big.runners().length === 2, 'the resume');
  await work(big.id, 3);
  await work(other.id, 1);
  machine.read();
  close();
  await until(() => agent('other').stopped?.kind === 'paused', 'the other one paused');
  close();
  await settle();
  expect(agent('big').stopped).toBeNull();
});

linux('a value moving across the brake after a pause is told once', async () => {
  const { client, machine, launch, agent } = await serve({ holdMs: 60_000, calmMs: 60_000 });
  const one = await launch('one');
  const idle = await program(IDLE);
  const gb = 1024 ** 3;
  machine.used.set(one.id, { cpu: 0, memory: 3 * gb, processes: [idle.ref] });
  report(one.runner, 'started');
  await settle();
  report(one.runner, 'done');
  const told: (string | undefined)[] = [];
  client.on('machine.changed', ({ machine: state }) => told.push(state?.text));
  const read = (available: number) => {
    machine.state.available = available;
    machine.read();
  };

  read(3);
  await until(() => stopped(idle.child.pid!), 'frozen');
  await new Promise((resolve) => setTimeout(resolve, 150));
  read(3);
  await until(() => agent('one').stopped?.kind === 'paused' && one.runner.closed, 'the pause');
  read(5);
  await settle();
  const before = told.length;
  for (let i = 0; i < 6; i++) {
    read(7);
    read(5);
  }
  read(50);
  await settle();
  expect(told).toHaveLength(before);
});

// Three times past the declared level, for as long as readings must to count.
async function threePasses(machine: ReturnType<typeof fakeMachine>) {
  for (let i = 0; i < 3; i++) {
    machine.hot();
    await new Promise((resolve) => setTimeout(resolve, 1100));
    machine.read();
    machine.cool();
  }
}

// An emergency that starts at the first reading past it.
function quickHome(sensors?: object) {
  const where = home();
  const config = globalConfigPath(rucherPaths(where.env).config);
  const machine = { points: 8, brake: { seconds: 0 }, ...(sensors ? { sensors } : {}) };
  writeFileSync(config, JSON.stringify({ machine }));
  return { ...where, config };
}

linux('a sensor often past its limit stops braking, and a limit is suggested', async () => {
  const { client, machine } = await serve({ recurMs: 0 }, quickHome());
  await threePasses(machine);
  const { machine: shown } = await client.request('server.status', {});
  expect(shown?.text).toBe('');
  expect(shown?.warning).toContain('board passed 86 °C 3 times, up to 88 °C, with no shutdown.');
  expect(shown?.warning).toContain('add inside "machine" in ');
  expect(shown?.warning).toContain('"sensors": { "board": { "close": 86, "brake": 90 } }');
});

linux('two suggestions come as one, fitting the sensors the config holds', async () => {
  const where = quickHome({ elsewhere: { brake: 70 } });
  const { client, machine } = await serve({ recurMs: 0 }, where);
  machine.state.other = 'sensor-a';
  await threePasses(machine);
  const { machine: shown } = await client.request('server.status', {});
  expect(shown?.warning).toContain('add inside "machine", "sensors" in ');
  expect(shown?.warning).toContain(
    '"board": { "close": 86, "brake": 90 }, "sensor-a": { "close": 86, "brake": 90 }',
  );
});

linux('a shared name gets no line', async () => {
  const { client, machine } = await serve({ recurMs: 0 }, quickHome());
  machine.state.other = 'board';
  await threePasses(machine);
  const { machine: shown } = await client.request('server.status', {});
  expect(shown?.warning).toContain('no safe line can be given for it');
  expect(shown?.warning).not.toContain('"close"');
});

linux('a config broken while the server runs keeps its last settings, and says so', async () => {
  const where = quickHome({ board: { close: 45, brake: 50 } });
  const { client, machine } = await serve({}, where);
  machine.state.temperature = 60;
  machine.state.nearFor = 60_000;
  machine.read();
  writeFileSync(where.config, '{ "nope": 1 }');
  machine.read();
  const { machine: shown } = await client.request('server.status', {});
  expect(shown?.text).toContain('board 60 °C, limit 50');
  expect(shown?.warning).toContain('the machine settings that last loaded stay in force');
});

// Its turn is over while a command it left in the background runs on.
linux('one paused while it waits for its own background command goes on', async () => {
  const { machine, launch, agent, lines } = await serve();
  const one = await launch('one');
  const suites = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [suites.ref] });
  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await until(() => suites.child.signalCode !== null, 'its command ended');
  await until(() => lines('agent.paused').length === 1, 'the session told');
  expect(lines('agent.paused')[0]!.data).toMatchObject({ resumes: true });
  machine.used.clear();
  machine.read();
  await settle();
  expect(one.runners()).toHaveLength(1);

  machine.cool();
  await until(() => (one.runners()[1]?.sent.length ?? 0) > 0, 'the resume');
  expect(one.runners()[1]!.sent[0]!.text).toContain('background commands');
  await until(() => !agent('one').stopped, 'the mark cleared');
  await settle();
  expect(one.runners()).toHaveLength(2);
});

linux('an emergency takes one that waits on its own command, which goes on after', async () => {
  const { machine, launch, agent } = await serve();
  const one = await launch('one');
  const suites = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [suites.ref] });
  machine.hot();
  await until(() => stopped(suites.child.pid!), 'frozen');
  await new Promise((resolve) => setTimeout(resolve, 150));
  machine.read();
  await until(() => agent('one').stopped?.kind === 'paused', 'the pause');
  await settle();
  expect(one.runners()).toHaveLength(1);
  machine.used.clear();
  machine.cool();
  await until(() => (one.runners()[1]?.sent.length ?? 0) > 0, 'the resume');
});

// A second server on what the first one left.
async function again({ root, env }: ReturnType<typeof home>) {
  const harness = fakeHarness();
  const machine = fakeMachine();
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => harness,
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    aliveMs: 30,
    machine: machine.monitor,
    pause: { calmMs: 100 },
    log: { path: join(root, 'server.log'), write: () => undefined },
  });
  cleanups.unshift(() => server.stop());
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const runners = (id: number) => harness.runners.filter((one) => one.opts.agent?.id === id);
  return { client, runners };
}

linux('one stopped by hand is not set back to work by a pause, nor by a restart', async () => {
  const where = home();
  const { server, client, session, machine, launch, agent } = await serve({}, where);
  const one = await launch('one');
  report(one.runner, 'started');
  await settle();
  await client.request('chat.interrupt', { session, target: { to: 'agent', name: 'one' } });
  machine.hot();
  machine.cool();
  await settle();
  expect(one.runners()).toHaveLength(1);

  await server.stop();
  const { runners } = await again(where);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(runners(one.id)).toHaveLength(0);
  expect(agent('one').stopped).toMatchObject({ kind: 'paused', cause: 'on request' });
});

linux('one an older server left paused with no place goes on after a restart', async () => {
  const where = home();
  const { server, session, launch, agent } = await serve({}, where);
  const one = await launch('one');
  await settle();
  await server.stop();
  inCarnet(where.env, (carnet) => {
    carnet.agents.clearStop(one.id);
    carnet.agents.markStopped(one.id, { kind: 'paused', cause: 'board 98 °C for 60 s' });
    carnet.mainContext.enqueue(
      session,
      pausedContext(carnet.agents.byId(one.id)!, 'board 98 °C for 60 s', false),
    );
  });

  const { runners } = await again(where);
  await until(() => (runners(one.id)[0]?.sent.length ?? 0) > 0, 'the resume');
  expect(runners(one.id)[0]!.resumed).toBe(one.runner.id);
  expect(runners(one.id)[0]!.sent[0]!.text).toContain('background commands');
  await until(() => !agent('one').stopped, 'the mark cleared');
  await settle();
  expect(runners(one.id)).toHaveLength(1);
});

linux('one that cannot go on is told at once', async () => {
  const { harness, machine, launch, agent, lines } = await serve();
  const one = await launch('one');
  const suites = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [suites.ref] });
  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await until(() => lines('agent.paused').length === 1, 'the pause');
  harness.startError = new Error('no harness today');
  machine.used.clear();
  machine.cool();
  await until(() => lines('agent.failed').length === 1, 'the failure told');
  expect(agent('one').stopped?.kind).toBe('down');
});

for (const how of ['the agent', 'its job', 'everything', 'agent_interrupt'] as const) {
  linux(`a stop of ${how} keeps a paused one paused, until a person resumes it`, async () => {
    const where = home();
    const { server, client, session, machine, launch, agent, lines } = await serve({}, where);
    const one = await launch('one');
    const suites = await program(IDLE);
    machine.used.set(one.id, { cpu: 3, memory: 0, processes: [suites.ref] });
    machine.state.temperature = 83;
    machine.state.nearFor = 60_000;
    machine.read();
    await until(() => lines('agent.paused').length === 1, 'the pause');

    if (how === 'its job') {
      await client.request('job.stop', { session, job: agent('one').job! });
    } else if (how === 'agent_interrupt') {
      await client.request('session.resume', { session });
      await client.request('chat.send', {
        session,
        target: { to: 'main' },
        text: call('agent_interrupt', { job: agent('one').job }),
      });
      await until(() => !!agent('one').note?.startsWith('paused'), 'left paused');
    } else {
      const target =
        how === 'the agent' ? ({ to: 'agent', name: 'one' } as const) : ({ to: 'all' } as const);
      await client.request('chat.interrupt', { session, target });
    }
    machine.used.clear();
    machine.cool();
    await settle();
    expect(one.runners()).toHaveLength(1);
    expect(agent('one').stopped).toMatchObject({ kind: 'paused', cause: 'on request' });

    await server.stop();
    const { runners, client: second } = await again(where);
    const offered = async () => {
      const { workspaces } = await second.request('state.snapshot', {});
      const agents = workspaces[0]!.sessions.flatMap((view) => view.agents);
      return agents.find(({ name }) => name === 'one')?.forceStart?.question;
    };
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(runners(one.id)).toHaveLength(0);
    expect(agent('one').stopped?.kind).toBe('paused');
    expect(await offered()).toBeUndefined();

    await second.request('agent.resume', { session, agents: ['one'] });
    await until(() => (runners(one.id)[0]?.sent.length ?? 0) > 0, 'the resume');
    expect(runners(one.id)[0]!.sent[0]!.text).toContain('You were paused');
  });
}

// Its turn over, a stop by hand finds nothing to cut.
for (const how of ['the agent', 'its job', 'everything', 'agent_interrupt'] as const) {
  linux(`a stop of ${how} before the pause is not undone by it`, async () => {
    const { client, session, machine, launch, agent, lines } = await serve();
    const one = await launch('one');
    const suites = await program(IDLE);
    machine.used.set(one.id, { cpu: 3, memory: 0, processes: [suites.ref] });
    await settle();
    if (how === 'its job') {
      await client.request('job.stop', { session, job: agent('one').job! });
    } else if (how === 'agent_interrupt') {
      await client.request('session.resume', { session });
      await client.request('chat.send', {
        session,
        target: { to: 'main' },
        text: call('agent_interrupt', { job: agent('one').job }),
      });
      await settle();
      await settle();
    } else {
      const target =
        how === 'the agent' ? ({ to: 'agent', name: 'one' } as const) : ({ to: 'all' } as const);
      await client.request('chat.interrupt', { session, target });
    }
    expect(agent('one').stopped).toMatchObject({ kind: 'paused', cause: 'on request' });
    machine.used.clear();
    machine.hot();
    machine.cool();
    await settle();
    expect(lines('agent.paused')).toEqual([]);
    expect(one.runners()).toHaveLength(1);
  });
}

for (const hot of [false, true]) {
  const when = hot ? 'once the computer is calm' : 'at once on a calm computer';
  linux(`agent_modify sets a stopped, paused one going ${when}`, async () => {
    const where = home();
    const { client, session, harness, machine, launch, agent, lines } = await serve({}, where);
    const one = await launch('one');
    const suites = await program(IDLE);
    machine.used.set(one.id, { cpu: 3, memory: 0, processes: [suites.ref] });
    machine.state.temperature = 83;
    machine.state.nearFor = 60_000;
    machine.read();
    await until(() => lines('agent.paused').length === 1, 'the pause');
    await client.request('session.resume', { session });
    const main = () => harness.runners.find((runner) => !runner.opts.agent)!;
    const say = (tool: string, args: Record<string, unknown>) =>
      client.request('chat.send', {
        session,
        target: { to: 'main' },
        text: call(tool, args),
      });
    await say('agent_interrupt', { name: 'one' });
    await until(() => agent('one').note?.startsWith('paused') === true, 'left paused');
    await settle();
    machine.used.clear();
    if (!hot) {
      machine.cool();
      await settle();
      expect(one.runners()).toHaveLength(1);
    }

    const events: string[] = [];
    client.on('chat.message', ({ text }) => events.push(text));
    await client.request('state.subscribe', {});
    await say('agent_modify', { name: 'one', text: 'use postgres' });
    await until(() => main().sent.length > 1, 'sent');
    if (hot) {
      await until(() => events.some((text) => text.includes('waits to start')), 'the wait told');
      expect(one.runners()).toHaveLength(1);
      machine.cool();
    }
    await until(() => (one.runners()[1]?.sent.length ?? 0) > 1, 'it goes on');
    await settle();
    expect(one.runners()).toHaveLength(2);
    const sent = one.runners()[1]!.sent.map((input) => input.text);
    expect(sent[0]).toContain('You were paused');
    expect(sent.filter((text) => text.includes('use postgres'))).toHaveLength(1);
    const holds = inCarnet(where.env, (carnet) => carnet.tokenLimits.holds());
    expect(holds).toEqual([]);
  });
}

linux('one handed in, its message unread, reads it after an emergency', async () => {
  const { root, client, session, machine, launch, agent } = await serve();
  const one = await launch('one');
  one.runner.holding = false;
  await one.runner.send(handIn(root, 'one'));
  await until(() => one.runner.closed, 'the hand in');
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'one' },
    text: 'open',
  });
  const second = () => one.runners()[1]!;
  await until(() => (one.runners()[1]?.sent.length ?? 0) > 0, 'resumed');
  second().holding = true;
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'one' },
    text: 'one more thing',
  });
  await until(() => second().unread.length === 1, 'unread');
  const suites = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [suites.ref] });
  machine.hot();
  await until(() => stopped(suites.child.pid!), 'frozen');
  await new Promise((resolve) => setTimeout(resolve, 150));
  machine.read();
  await until(() => second().closed, 'the pause');
  machine.used.clear();
  machine.cool();
  await until(() => (one.runners()[2]?.sent.length ?? 0) > 0, 'the message');
  await settle();
  expect(one.runners()).toHaveLength(3);
  expect(one.runners()[2]!.sent.map((input) => input.text)).toEqual(['one more thing']);
  expect(agent('one').status).not.toBe('running');
});

linux('a heavy command counts with its agent, and ends with it', async () => {
  const { env, machine, launch, agent } = await serve({ calmMs: 60_000 });
  const light = await launch('light');
  const other = await launch('other');
  const [own, suite, busier] = [await program(IDLE), await program(IDLE), await program(IDLE)];
  machine.used.set(light.id, { cpu: 0.1, memory: 0, processes: [own.ref] });
  machine.used.set(other.id, { cpu: 2, memory: 0, processes: [busier.ref] });
  machine.heavy.set('suite', { agent: light.id, cpu: 6, memory: 0, processes: [suite.ref] });

  machine.state.temperature = 83;
  machine.state.nearFor = 60_000;
  machine.read();
  await until(() => agent('light').stopped?.kind === 'paused', 'the pause');
  // Only the first pause is looked at.
  machine.cool();
  await until(() => suite.child.signalCode !== null, 'its command ended');
  expect(light.runner.closed).toBe(true);
  expect(agent('other').stopped).toBeNull();
  // Kept for its return, whatever server it comes back under.
  expect(inCarnet(env, (carnet) => carnet.agents.roomEntries())).toMatchObject([
    { id: light.id, entry: { points: 1 } },
  ]);
});

linux('the brake freezes a command with its agent', async () => {
  const { client, machine, launch } = await serve({ freezeMs: 60_000 });
  const one = await launch('one');
  const suite = await program(IDLE);
  // Its agent has nothing else at work.
  machine.heavy.set('suite', { agent: one.id, cpu: 6, memory: 0, processes: [suite.ref] });
  machine.hot();
  await until(() => stopped(suite.child.pid!), 'frozen');
  // Nothing starts by hand meanwhile.
  const forced = await client.request('command.start', { key: 'any' });
  expect(forced).toMatchObject({ started: false, reason: expect.stringContaining('emergency') });
});

linux('the brake freezes the command of a session by turns, never its conversation', async () => {
  const { machine, launch, harness } = await serve({ freezeMs: 100 });
  // An agent with nothing at work, so that the session is open.
  await launch('one');
  const suite = await program(IDLE);
  machine.heavy.set('suite', { cpu: 6, memory: 0, processes: [suite.ref] });
  machine.hot();
  const frozen = () => stopped(suite.child.pid!);
  await until(frozen, 'frozen');
  // Nothing can be paused for it: it runs again, and is held again while the danger lasts.
  await settle();
  machine.read();
  await until(() => !frozen(), 'its turn');
  await until(() => {
    machine.read();
    return frozen();
  }, 'frozen again');
  expect(harness.runners.every((runner) => !runner.closed)).toBe(true);
  expect(suite.child.signalCode).toBeNull();
  machine.cool();
  await settle();
  machine.read();
  await until(() => !frozen(), 'released');
});

linux('a light agent is frozen once, whatever the turns of a session command', async () => {
  const { machine, launch } = await serve({ freezeMs: 100 });
  const light = await launch('light');
  const [own, suite] = [await program(IDLE), await program(IDLE)];
  machine.used.set(light.id, { cpu: 0.1, memory: 0, processes: [own.ref] });
  machine.heavy.set('suite', { cpu: 6, memory: 0, processes: [suite.ref] });
  machine.hot();
  const held = () => [own, suite].map(({ child }) => stopped(child.pid!));
  await until(() => held().every(Boolean), 'both frozen');
  await settle();
  machine.read();
  await until(() => !held().some(Boolean), 'the first freeze over');
  for (let turn = 0; turn < 3; turn += 1) {
    await until(() => {
      machine.read();
      return held()[1]!;
    }, 'its command held again');
    // Several readings within one freeze.
    for (let reading = 0; reading < 3; reading += 1) {
      machine.read();
      expect(held()).toEqual([false, true]);
    }
    await settle();
    machine.read();
    await until(() => !held()[1], 'its turn');
  }
  // One worth pausing brings back the freeze of all.
  await until(() => {
    machine.read();
    return held()[1]!;
  }, 'held once more');
  machine.used.set(light.id, { cpu: 3, memory: 0, processes: [own.ref] });
  machine.read();
  expect(held()).toEqual([true, true]);
});

linux('one queued for room leaves the queue when paused, until a person resumes it', async () => {
  const { client, session, harness, machine, agent } = await serve();
  machine.hot();
  const { agent: created } = await client.request('agent.create', {
    session,
    name: 'one',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const runners = () => harness.runners.filter((one) => one.opts.agent?.id === created.id);
  await until(() => !!agent('one').waitingForRoomSince, 'queued');
  const target = { to: 'agent', name: 'one' } as const;
  await client.request('chat.interrupt', { session, target });
  expect(agent('one').stopped).toMatchObject({ kind: 'paused', cause: 'on request' });
  expect(agent('one').waitingForRoomSince).toBeNull();
  // Twice is once.
  await client.request('chat.interrupt', { session, target });
  expect((await client.request('server.status', {})).sessions).toEqual([]);

  machine.cool();
  await settle();
  expect(runners()).toHaveLength(0);

  await client.request('agent.resume', { session, agents: ['one'] });
  await until(() => (runners()[0]?.sent.length ?? 0) > 0, 'its brief');
  expect(agent('one').stopped).toBeNull();
});

linux('a restart starts no paused one, nor does what was queued when it was paused', async () => {
  const where = home();
  const { server, client, session, launch, agent } = await serve({}, where);
  const one = await launch('one');
  report(one.runner, 'started');
  await settle();
  one.runner.holding = true;
  const target = { to: 'agent', name: 'one' } as const;
  await client.request('chat.send', { session, target, text: 'then the tests' });
  await client.request('chat.interrupt', { session, target });
  await settle();
  await server.stop();

  const { client: second, runners } = await again(where);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(runners(one.id)).toHaveLength(0);
  expect(agent('one').stopped).toMatchObject({ kind: 'paused', cause: 'on request' });

  await second.request('agent.resume', { session, agents: ['one'] });
  await until(() => (runners(one.id)[0]?.sent.length ?? 0) > 1, 'what it had not read');
  expect(runners(one.id)[0]!.resumed).toBe(one.runner.id);
  expect(runners(one.id)[0]!.sent.map((input) => input.text)).toEqual([
    expect.stringContaining('You were paused'),
    'then the tests',
  ]);
});

// Still up for the seconds a server gives a process to end.
const STUBBORN = `process.on('SIGTERM', () => {}); ${IDLE}`;

async function ending() {
  const served = await serve();
  const { client, session, machine, launch, agent } = served;
  const one = await launch('one');
  report(one.runner, 'started');
  report(one.runner, 'done');
  await settle();
  const stubborn = await program(STUBBORN);
  machine.used.set(one.id, { cpu: 1, memory: 1, processes: [stubborn.ref] });
  machine.read();
  const target = { to: 'agent', name: 'one' } as const;
  const pause = client.request('chat.interrupt', { session, target });
  await until(() => agent('one').stopped?.cause === 'on request', 'shown paused');
  return { ...served, one, target, pause };
}

linux('a resume while a pause still ends the processes waits for it', async () => {
  const { client, session, agent, one, target, pause } = await ending();
  await client.request('agent.resume', { session, agents: ['one'] });
  await pause;
  await settle();
  expect(agent('one').stopped).toBeNull();
  await client.request('chat.send', { session, target, text: 'then the tests' });
  await until(
    () => one.runners()[1]!.sent.some(({ text }) => text.includes('then the tests')),
    'told',
  );
});

linux('a message while a pause still ends the processes starts it once over', async () => {
  const { client, session, agent, one, target, pause } = await ending();
  await client.request('chat.send', { session, target, text: 'then the tests' });
  await pause;
  await until(
    () => !!one.runners()[1]?.sent.some(({ text }) => text.includes('then the tests')),
    'told',
  );
  expect(agent('one').stopped).toBeNull();
});

test.each(['chat.interrupt', 'agent.pause'] as const)(
  'with a full room, %s of all starts none of those that wait',
  async (how) => {
    const { client, session, harness, agent } = await serve();
    const names = Array.from({ length: 12 }, (_, index) => `a${index}`);
    for (const name of names) {
      await client.request('agent.create', {
        session,
        name,
        task: 't',
        kind: 'research',
        mode: 'cold',
        mission: 'Look.',
      });
    }
    await settle();
    const started = harness.runners.length;
    expect(names.filter((name) => agent(name).waitingForRoomSince).length).toBeGreaterThan(1);
    if (how === 'agent.pause') await client.request(how, { session, agents: names });
    else await client.request(how, { session, target: { to: 'all' } });
    await settle();
    expect(harness.runners).toHaveLength(started);
    expect(names.map((name) => agent(name).stopped?.cause)).toEqual(names.map(() => 'on request'));
  },
);

test("stopping all starts no fork that waits for the main's turn", async () => {
  const { client, session, harness, agent } = await serve();
  for (const text of ['hello', 'open']) {
    await client.request('chat.send', { session, target: { to: 'main' }, text });
    await settle();
  }
  await client.request('agent.create', {
    session,
    name: 'one',
    task: 't',
    kind: 'research',
    mode: 'fork',
    mission: 'Look.',
  });
  expect(agent('one').deferred).toBe(true);
  const made = harness.runners.length;
  await client.request('chat.interrupt', { session, target: { to: 'all' } });
  await settle();
  expect(harness.runners).toHaveLength(made);
  expect(agent('one').stopped?.cause).toBe('on request');
  await client.request('agent.resume', { session, agents: ['one'] });
  await until(() => harness.runners.length === made + 1, 'resumed');
});

linux('a pause that joins one for heat waits for no call', async () => {
  const { client, session, machine, launch, agent } = await serve();
  const one = await launch('one');
  report(one.runner, 'started');
  machine.hot();
  await settle();
  await client.request('chat.interrupt', { session, target: { to: 'agent', name: 'one' } });
  expect(agent('one').stopped).toMatchObject({ kind: 'paused', cause: 'on request' });
  machine.cool();
  await settle();
  expect(one.runners()).toHaveLength(1);
});

linux('a forced resume refused by an emergency leaves it paused', async () => {
  const { client, session, machine, launch, agent } = await serve();
  const one = await launch('one');
  report(one.runner, 'started');
  report(one.runner, 'done');
  await client.request('chat.interrupt', { session, target: { to: 'agent', name: 'one' } });
  machine.state.temperature = 95;
  machine.state.nearFor = 60_000;
  machine.read();
  await settle();
  const forced = await client.request('agent.resume', { session, agents: ['one'], force: true });
  expect(forced.agents[0]).toMatchObject({ started: false });
  expect(agent('one').stopped).toMatchObject({ kind: 'paused', cause: 'on request' });
  machine.cool();
  await client.request('agent.resume', { session, agents: ['one'] });
  await until(() => one.runners().length === 2, 'resumed');
});

linux('a message to one paused in a thread waits for the thread answer', async () => {
  const { env, client, session, harness, launch, agent } = await serve();
  const one = await launch('one');
  inCarnet(env, (carnet) =>
    carnet.questions.add(session, 'one', [{ text: 'Which store?', recommendation: 'redis' }]),
  );
  const { thread } = await client.request('discussion.open', {
    session,
    agent: 'one',
    item: 'question',
    n: 1,
  });
  await settle();
  one.runner.holding = true;
  await client.request('chat.send', {
    session,
    target: { to: 'thread', id: thread.id },
    text: 'why',
  });
  const target = { to: 'agent', name: 'one' } as const;
  await client.request('chat.interrupt', { session, target });
  // Its resumed turn lasts until said otherwise.
  harness.holdAgents = true;
  await client.request('chat.send', { session, target, text: 'then the tests' });
  await until(() => (one.runners()[1]?.sent.length ?? 0) > 0, 'resumed');
  const resumed = one.runners()[1]!;
  await settle();
  const told = () => resumed.sent.some(({ text }) => text.includes('then the tests'));
  expect(told()).toBe(false);
  await resumed.read('prompt');
  await until(told, 'told after the thread');
  expect(agent('one').stopped).toBeNull();
});
