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
  type MachineMonitor,
  type OwnerUsage,
  processMatches,
  type ProcessRef,
  processStart,
  rucherPaths,
} from '@rucher/system';
import { startServer } from '../src/index.ts';
import { fakeHarness, type FakeRunner } from './fake-harness.ts';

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
  const state = { available: 50, temperature: 40, nearFor: 0 };
  const used = new Map<number, Used>();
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
      sensors: [{ id: 'z', name: 'acpitz', temperature: seen.temperature, critical: 103 }],
    }),
    heldFor: () => 0,
    nearFor: () => seen.nearFor,
    track: () => undefined,
    usage: () => owners,
    onReading(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return {
    monitor,
    state,
    used,
    read: sample,
    hot() {
      state.temperature = 100;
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

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

async function serve(
  pause: NonNullable<Parameters<typeof startServer>[0]['pause']> = {},
  { root, env } = home(),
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
    pause: { calmMs: 0, freezeMs: 100, ...pause },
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
  console.log(server.address().port));`;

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

  machine.state.temperature = 96;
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
  expect(agent('big').stopped?.cause).toBe('acpitz is too hot');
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
  expect(agent('heavy').stopped?.cause).toBe('memory is low');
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
  expect(lines('machine.sensor')[0]!.data).toMatchObject({ sensor: 'acpitz' });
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
  const { machine, launch } = await serve({ freezeMs: 60_000 });
  const one = await launch('one');
  const process = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [process.ref] });
  report(one.runner, 'started');
  await settle();
  machine.state.temperature = 96;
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
  expect(first.agent('one').stopped).toMatchObject({ kind: 'paused', cause: 'memory is low' });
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

  machine.state.temperature = 96;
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
  machine.state.temperature = 96;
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
  expect(paused(lines('machine.sensor'))[0]).toMatchObject({ sensor: 'acpitz' });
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
  machine.state.temperature = 96;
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

linux('one waiting for the human is not set back to work by itself', async () => {
  const { client, session, machine, launch, lines, agent } = await serve();
  const one = await launch('one');
  const devServer = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [devServer.ref] });
  await settle();
  machine.state.temperature = 96;
  machine.state.nearFor = 60_000;
  machine.read();
  await until(() => lines('agent.paused').length === 1, 'the pause');
  expect(paused(lines('agent.paused'))[0]).toMatchObject({ resumes: false });
  machine.cool();
  await settle();
  expect(one.runners()).toHaveLength(1);
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'one' },
    text: 'go on',
  });
  await until(() => (one.runners()[1]?.sent.length ?? 0) > 0, 'the message');
  expect(one.runners()[1]!.sent[0]!.text).toContain('What you had left running was ended');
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
  machine.state.temperature = 96;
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
  await serve({}, where).catch(() => undefined);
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
          pausedContext(agent, 'memory is low', name === 'back'),
        );
      }
    });
    await serve({}, where).catch(() => undefined);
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
  machine.state.temperature = 96;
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
  one.runner.withdraw = async (id) => {
    const taken = await withdraw(id);
    asked = true;
    await new Promise((resolve) => setTimeout(resolve, 200));
    return taken;
  };
  await settle();
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'one' },
    text: 'one more thing',
  });
  machine.state.temperature = 96;
  machine.state.nearFor = 60_000;
  machine.read();
  await settle();
  report(one.runner, 'done');
  await until(() => asked, 'the message taken back');
  await one.runner.send(handIn(root, 'one'));
  await until(() => one.runner.unread.length === 1, 'the message given back');
  expect(one.runner.unread[0]!.text).toBe('one more thing');
  await one.runner.read('prompt');
  await until(() => agent('one').status === 'review' && one.runner.closed, 'the hand in told');
  expect(build.child.signalCode).toBeNull();
});

const never = () => new Promise<never>(() => undefined);

linux('a runner that never answers an interrupt or a close does not hold the pause', async () => {
  const { machine, launch, lines } = await serve({ toolWaitMs: 50 });
  const one = await launch('one');
  const build = await program(IDLE);
  machine.used.set(one.id, { cpu: 3, memory: 0, processes: [build.ref] });
  report(one.runner, 'started');
  one.runner.interrupt = never;
  one.runner.close = never;
  await settle();
  machine.state.temperature = 96;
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
  machine.state.temperature = 96;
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
  one.runner.withdraw = async (id) => {
    const taken = await withdraw(id);
    asked = true;
    await new Promise((resolve) => setTimeout(resolve, 200));
    return taken;
  };
  await settle();
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'one' },
    text: 'one more thing',
  });
  machine.state.temperature = 96;
  machine.state.nearFor = 60_000;
  machine.read();
  await settle();
  report(one.runner, 'done');
  await until(() => asked, 'the message taken back');
  one.runner.send = never;
  await send(handIn(root, 'one'));
  await until(() => agent('one').status === 'review' && one.runner.closed, 'the hand in told');
});
