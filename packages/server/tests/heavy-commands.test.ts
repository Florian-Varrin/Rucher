import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  type CommandRequest,
  createWorkspace,
  globalConfigPath,
  openCarnetStore,
  SENSOR_LIMITS,
} from '@rucher/core';
import { connectOrSpawn } from '@rucher/protocol/node';
import { createMachineMonitor, rucherPaths } from '@rucher/system';
import { type MainChannel, startServer } from '../src/index.ts';
import {
  type CommandRoom,
  type EndedCommand,
  HeavyCommands,
  type HeavyTicket,
} from '../src/heavy-commands.ts';
import { hooks } from '../src/run.ts';
import { fakeHarness, type FakeRunner } from './fake-harness.ts';
import { roomy } from './roomy.ts';
import { LONG } from '../../system/tests/patience.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function fakeRoom() {
  const shares = { full: false };
  const asked: HeavyTicket[] = [];
  const left: string[] = [];
  const room: CommandRoom = {
    ask: (ticket, on) => {
      asked.push(ticket);
      if (shares.full) on.held('the room is full');
      else on.start();
    },
    keep: () => undefined,
    leave: (key) => left.push(key),
  };
  return { room, asked, left, shares };
}

async function boot({ tells = false, git = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-heavy-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  if (git) {
    const run = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo });
    run('init', '-q');
    run('commit', '-q', '--allow-empty', '-m', 'first');
  }
  createWorkspace('shop', { repos: [repo], env });
  mkdirSync(join(globalConfigPath(rucherPaths(env).config), '..'), { recursive: true });
  writeFileSync(
    globalConfigPath(rucherPaths(env).config),
    JSON.stringify({ heavy: [{ command: 'pnpm test', points: 3 }] }),
  );
  const harness = fakeHarness();
  harness.capabilities.tellsCommandEnd = tells;
  let channel!: MainChannel;
  const given = fakeRoom();
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: (_store, main) => {
      channel = main;
      return harness;
    },
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    decider: roomy,
    closeTimeoutMs: 1_000,
    machine: createMachineMonitor({ sysRoot: join(root, 'no-sys') }),
    log: { path: join(root, 'server.log'), write: () => undefined },
    commands: given.room,
  });
  cleanups.unshift(() => server.stop());
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: git ? 'implement' : 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const runner = harness.runners.findLast((one) => one.opts.agent?.id === agent.id)!;
  await vi.waitFor(() => expect(runner.sent.length).toBeGreaterThan(0), LONG);
  const store = openCarnetStore({ env });
  cleanups.unshift(() => store.close());
  const guard = hooks(store, channel);
  const judge = (command: string, id?: number) =>
    guard.preToolUse({
      session: session.id,
      agent: id,
      tool: 'Bash',
      input: { command },
      cwd: repo,
      roots: [repo],
      access: id === undefined ? 'main' : 'read-only',
      fenced: false,
    } as Parameters<typeof guard.preToolUse>[0]);
  return { ...given, env, harness, client, session, agent, runner, guard, judge, store };
}

// A command asked, started and ended at once, as `rucher run` says it.
async function ran(
  runner: FakeRunner,
  command: string,
  more: Partial<CommandRequest>,
  during: () => void = () => {},
) {
  const { id, say } = asking(runner, command);
  const answer = join(runner.opts.commands!.directory, 'out', `${id}.json`);
  say(more);
  await vi.waitFor(() => expect(readFileSync(answer, 'utf8')).toContain('granted'), LONG);
  during();
  say({ ...more, state: 'ended', exitCode: 0 });
  await vi.waitFor(() => expect(existsSync(answer)).toBe(false), LONG);
}

test('a command of an agent with a worktree is kept with the code it ran on', async () => {
  const { runner, store, session, agent } = await boot({ git: true });
  const { loadJournal } = store.workspace(null);
  const space = store.forSession(session.id).agents.byId(agent.id)!.isolatedSpace!;
  await ran(runner, 'pnpm test | tail', { folder: space });
  await ran(runner, 'pnpm test', { folder: tmpdir() });
  await ran(runner, 'pnpm test', {});
  await ran(runner, 'pnpm test', { folder: space }, () =>
    writeFileSync(join(space, 'late.ts'), 'late\n'),
  );
  await ran(runner, 'pnpm test', { folder: space });
  await vi.waitFor(() => expect(loadJournal.commands().at(-1)!.code).not.toBeNull(), LONG);
  const rows = loadJournal.commands();
  expect(rows.map((row) => row.folder)).toEqual([space, tmpdir(), null, space, space]);
  expect(rows.slice(0, 3).map((row) => row.code)).toEqual([null, null, null]);
  expect(loadJournal.commandsOnCode(rows.at(-1)!.code!)).toMatchObject([{ id: rows.at(-1)!.id }]);
});

// What `rucher run` writes, from inside a conversation.
function asking(runner: FakeRunner, command: string, id: string = randomUUID()) {
  const { writable, directory } = runner.opts.commands!;
  const key = `${basename(directory)}/${id}`;
  let beat = 0;
  const say = (more: Partial<CommandRequest>) =>
    writeFileSync(
      join(writable, `${id}.json`),
      JSON.stringify({ state: 'asking', command, beat: ++beat, ...more }),
    );
  say({});
  return { id, key, say };
}

test('a heavy command alone is refused to agents and sessions, with the one to run', async () => {
  const { judge, agent } = await boot();
  for (const id of [undefined, agent.id]) {
    expect(judge('CI=1 pnpm test > out.log', id)).toMatchObject({
      decision: 'deny',
      reason: expect.stringContaining('CI=1 rucher run -- pnpm test > out.log'),
    });
    expect(judge('pnpm test cart.test.ts', id)).toBeUndefined();
    expect(judge('rucher run -- pnpm test', id)).toBeUndefined();
  }
  expect(judge('rucher run -- pnpm test && git push', agent.id)).toMatchObject({
    decision: 'deny',
  });
});

test('an agent and a session are told that their command ended, where the harness does not', async () => {
  const { harness, runner, asked, left, agent, session, store } = await boot();
  const main = harness.runners.find((one) => !one.opts.agent)!;
  for (const one of [runner, main]) {
    const before = one.sent.length;
    const { key, say } = asking(one, 'pnpm test');
    await vi.waitFor(() => expect(asked.at(-1)?.key).toBe(key), LONG);
    say({ state: 'running' });
    say({ state: 'ended', exitCode: 2 });
    await vi.waitFor(() => expect(one.sent.length).toBe(before + 1), { timeout: 5000 });
    expect(one.sent.at(-1)!.text).toContain('pnpm test');
    expect(one.sent.at(-1)!.text).toContain('2');
    expect(left).toContain(key);
  }
  expect(asked).toMatchObject([
    { owner: { session: session.id, agent: agent.id }, points: 3 },
    { owner: { session: session.id }, points: 3 },
  ]);
  expect(store.workspace(null).loadJournal.openCommands()).toEqual([]);
});

test('a conversation is given the sensor limits of its server', async () => {
  const { runner } = await boot();
  expect(JSON.parse(runner.opts.env![SENSOR_LIMITS]!)).toEqual({
    sensors: {},
    ignoredSensors: [],
  });
});

test('a harness that tells it itself is left to do so', async () => {
  const { runner, left } = await boot({ tells: true });
  const before = runner.sent.length;
  const { id, key, say } = asking(runner, 'pnpm test');
  say({ state: 'asking' });
  await vi.waitFor(
    () => expect(existsSync(join(runner.opts.commands!.directory, 'out', `${id}.json`))).toBe(true),
    LONG,
  );
  say({ state: 'ended', exitCode: 0 });
  await vi.waitFor(() => expect(left).toEqual([key]), LONG);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(runner.sent).toHaveLength(before);
});

test('a stopped agent gives back what its command held', async () => {
  const { runner, asked, left, client, session } = await boot();
  const { key } = asking(runner, 'pnpm test');
  await vi.waitFor(() => expect(asked).toHaveLength(1), LONG);
  await client.request('agent.close', { session: session.id, agent: 'look' });
  await vi.waitFor(() => expect(left).toEqual([key]), LONG);
});

test('a pause gives back the commands that wait and run, and their end wakes nobody', async () => {
  const { runner, asked, left, shares, client, session } = await boot();
  const running = asking(runner, 'pnpm test');
  await vi.waitFor(() => expect(asked).toHaveLength(1), LONG);
  running.say({ state: 'running' });
  shares.full = true;
  const waiting = asking(runner, 'pnpm test');
  await vi.waitFor(() => expect(asked).toHaveLength(2), LONG);
  await client.request('chat.interrupt', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
  });
  expect(left).toEqual([waiting.key, running.key]);
  const { writable } = runner.opts.commands!;
  // Still told so by its file, it is not asked for again.
  waiting.say({});
  const before = runner.sent.length;
  running.say({ state: 'ended', exitCode: 0 });
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(asked).toHaveLength(2);
  expect(runner.sent).toHaveLength(before);
  rmSync(join(writable, `${waiting.id}.json`));
});

test("a conversation cannot take another's command by its id", async () => {
  const { harness, runner, asked, left } = await boot();
  const main = harness.runners.find((one) => !one.opts.agent)!;
  const theirs = asking(runner, 'pnpm test');
  await vi.waitFor(() => expect(asked).toHaveLength(1), LONG);
  theirs.say({ state: 'running' });
  const mine = asking(main, 'make', theirs.id);
  mine.say({ state: 'ended', exitCode: 0 });
  const next = asking(main, 'last');
  await vi.waitFor(() => expect(asked.at(-1)?.key).toBe(next.key), LONG);
  expect(asked).toHaveLength(2);
  expect(left).toEqual([]);
  theirs.say({ state: 'ended', exitCode: 0 });
  await vi.waitFor(() => expect(left).toEqual([theirs.key]), LONG);
});

test('a link or a pipe where a request goes is not read', async () => {
  const { runner, asked, env } = await boot();
  const { writable } = runner.opts.commands!;
  const elsewhere = join(env.RUCHER_HOME!, 'request');
  writeFileSync(elsewhere, JSON.stringify({ state: 'asking', command: 'linked', beat: 1 }));
  symlinkSync(elsewhere, join(writable, `${randomUUID()}.json`));
  mkdirSync(join(writable, `${randomUUID()}.json`));
  if (process.platform !== 'win32') {
    execFileSync('mkfifo', [join(writable, `${randomUUID()}.json`)]);
  }
  asking(runner, 'last');
  await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0), LONG);
  expect(asked.map(({ command }) => command)).toEqual(['last']);
});

test('where nothing reserves, a bare heavy command is not refused', async () => {
  const { session, agent, env } = await boot();
  const store = openCarnetStore({ env });
  cleanups.unshift(() => store.close());
  const judged = (reserves: boolean) =>
    hooks(store, { agentPausing: () => false } as unknown as MainChannel, reserves).preToolUse({
      session: session.id,
      agent: agent.id,
      tool: 'Bash',
      input: { command: 'pnpm test' },
      cwd: env.HOME!,
      roots: [env.HOME!],
      access: 'read-only',
      fenced: false,
    } as Parameters<ReturnType<typeof hooks>['preToolUse']>[0]);
  expect(judged(true)).toMatchObject({ decision: 'deny' });
  expect(judged(false)).toBeUndefined();
});

test('a command that waits keeps its place while its agent is frozen', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rucher-frozen-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = { RUCHER_HOME: root, HOME: root };
  const { room, asked, left, shares } = fakeRoom();
  shares.full = true;
  let frozen = true;
  const commands = new HeavyCommands({
    env,
    room,
    machine: createMachineMonitor({ sysRoot: join(root, 'no-sys') }),
    journal: { ask: () => 1, start: () => {}, end: () => {}, open: () => [], code: () => {} },
    code: () => Promise.resolve(undefined),
    heavy: () => [],
    rucher: ['rucher'],
    ended: () => {},
    frozen: () => frozen,
    log: () => {},
    pollMs: 5,
    silentMs: 50,
  });
  cleanups.unshift(() => commands.stop());
  const { writable } = commands.open({ session: 's', agent: 1 }).commands;
  const request = { state: 'asking', command: 'pnpm test', beat: 1 };
  writeFileSync(join(writable, `${randomUUID()}.json`), JSON.stringify(request));
  await vi.waitFor(() => expect(asked).toHaveLength(1), LONG);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(left).toEqual([]);
  // Silent on its own, it is gone.
  frozen = false;
  await vi.waitFor(() => expect(left).toEqual([asked[0]!.key]), LONG);
});

test('a code is kept only when the same at the start and at the end', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rucher-code-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const { room } = fakeRoom();
  const codes: (string | undefined | Error | Promise<never>)[] = [];
  const kept: string[] = [];
  const logged: string[] = [];
  let rows = 0;
  const commands = new HeavyCommands({
    env: { RUCHER_HOME: root, HOME: root },
    room,
    machine: createMachineMonitor({ sysRoot: join(root, 'no-sys') }),
    journal: {
      ask: () => ++rows,
      start: () => {},
      end: () => {},
      open: () => [],
      code: (id, code) => kept.push(`${id} ${code}`),
    },
    code: (_owner, _command, _folder, signal) => {
      const next = codes.shift();
      if (next === never) signals.push(signal);
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve(next);
    },
    heavy: () => [],
    rucher: ['rucher'],
    ended: () => {},
    frozen: () => false,
    log: (line) => logged.push(line),
    pollMs: 5,
  });
  cleanups.unshift(() => commands.stop());
  const opened = commands.open({ session: 's', agent: 1 });
  const runner = { opts: { commands: opened.commands } } as FakeRunner;
  // Changed meanwhile, unknown at the start, gone at the end, failing, never read in time, then the
  // same twice.
  const never = new Promise<never>(() => {});
  const signals: (AbortSignal | undefined)[] = [];
  codes.push('a', 'b', undefined, 'a', undefined, 'a', new Error('gone'), never, 'c', 'c');
  for (let index = 0; index < 6; index++) await ran(runner, 'pnpm test', { folder: root });
  await vi.waitFor(() => expect(kept).toEqual(['6 c']), LONG);
  expect(logged).toEqual(['code of a command not read: gone']);
  expect(signals.map((signal) => signal?.aborted)).toEqual([true]);
});

test('a stop while the start code is read keeps the command from starting', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rucher-stop-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const { room, asked, left } = fakeRoom();
  const started: number[] = [];
  let read: ((code: string) => void) | undefined;
  const commands = new HeavyCommands({
    env: { RUCHER_HOME: root, HOME: root },
    room,
    machine: createMachineMonitor({ sysRoot: join(root, 'no-sys') }),
    journal: {
      ask: () => 1,
      start: (id) => started.push(id),
      end: () => {},
      open: () => [],
      code: () => {},
    },
    code: () => new Promise((resolve) => (read = resolve)),
    heavy: () => [],
    rucher: ['rucher'],
    ended: () => {},
    frozen: () => false,
    log: () => {},
    pollMs: 5,
  });
  cleanups.unshift(() => commands.stop());
  const owner = { session: 's', agent: 1 };
  const runner = { opts: { commands: commands.open(owner).commands } } as FakeRunner;
  const { id, key, say } = asking(runner, 'pnpm test');
  say({ folder: root });
  await vi.waitFor(() => expect(read).toBeDefined(), LONG);
  commands.dropWaiting(owner);
  read!('a');
  await new Promise((resolve) => setTimeout(resolve, 50));
  const answer = join(runner.opts.commands!.directory, 'out', `${id}.json`);
  expect(JSON.parse(readFileSync(answer, 'utf8'))).toEqual({ state: 'dropped' });
  expect(asked).toHaveLength(1);
  expect(left).toEqual([key]);
  expect(started).toEqual([]);
});

test('only a command its server left running is found again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rucher-found-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const { room, asked } = fakeRoom();
  const ended: EndedCommand[] = [];
  const serve = (silentMs: number) => {
    const commands = new HeavyCommands({
      env: { RUCHER_HOME: root, HOME: root },
      room,
      machine: createMachineMonitor({ sysRoot: join(root, 'no-sys') }),
      journal: { ask: () => 1, start: () => {}, end: () => {}, open: () => [], code: () => {} },
      code: () => Promise.resolve(undefined),
      heavy: () => [],
      rucher: ['rucher'],
      ended: (command) => ended.push(command),
      frozen: () => false,
      log: () => {},
      pollMs: 5,
      silentMs,
    });
    cleanups.unshift(() => commands.stop());
    return commands;
  };
  const first = serve(60_000);
  const [closed, left] = [1, 2].map((agent) => ({ session: 's', agent }));
  for (const owner of [closed!, left!]) {
    const { writable } = first.open(owner).commands;
    const request = { state: 'asking', command: `suite ${owner.agent}`, beat: 1 };
    writeFileSync(join(writable, `${randomUUID()}.json`), JSON.stringify(request));
  }
  await vi.waitFor(() => expect(asked).toHaveLength(2), LONG);
  first.close(closed!);
  first.stop();
  first.close(left!);
  expect(ended).toEqual([]);
  serve(50);
  // Its process is gone: it is ended for want of news.
  await vi.waitFor(() => expect(ended.length).toBeGreaterThan(0), LONG);
  expect(ended).toEqual([{ owner: left, command: 'suite 2', exitCode: null, recovered: true }]);
});
