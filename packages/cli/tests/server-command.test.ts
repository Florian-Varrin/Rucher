import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { globalConfigPath } from '@rucher/config';
import {
  databasePath,
  processStart,
  runningServer,
  rucherPaths,
  serverLockPath,
  serverLogPath,
  serverSocketPath,
} from '@rucher/system';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  CARNET_SCHEMA_VERSION,
  createWorkspace,
  loadWorkspace,
  openWorkspaceCarnet,
} from '@rucher/core';
import {
  encodeLine,
  ERROR_CODES,
  failure,
  parseLine,
  PROTOCOL_VERSION,
  success,
  type HarnessBinary,
} from '@rucher/protocol';
import { connectOrSpawn, socketTransport } from '@rucher/protocol/node';
import { type RunningServer, startServer } from '@rucher/server';
import {
  type ChatInput,
  connectServer,
  serverChat,
  serverStart,
  serverStatus,
  serverStop,
  versionInfo,
} from '../src/commands/server.ts';
import { newSessionInterface } from '../src/commands/launch.ts';
import packageJson from '../package.json' with { type: 'json' };
import { fakeHarness } from '../../server/tests/fake-harness.ts';
import { makeIo, tempDirectory } from './helpers.ts';
import { LONG } from '../../system/tests/patience.ts';

const running: RunningServer[] = [];

test('version --json names the app that goes with this CLI', () => {
  const io = makeIo();
  versionInfo(io, true);
  expect(packageJson.appVersion).toBeTruthy();
  expect(JSON.parse(io.output.join(''))).toMatchObject({ appVersion: packageJson.appVersion });
});

afterEach(async () => {
  for (const server of running.splice(0)) await server.stop();
});

async function boot(binary?: HarnessBinary, harness = fakeHarness()) {
  const io = makeIo();
  const repo = join(tempDirectory('repo-'), 'shop-api');
  mkdirSync(repo, { recursive: true });
  createWorkspace('shop', { repos: [repo], env: io.env });
  const server = await startServer({
    env: io.env,
    version: '0.0.0-test',
    harness: () => Object.assign(harness, binary ? { binary } : {}),
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    pollMs: 20,
    idleMinutes: 0,
  });
  running.push(server);
  return { io, server, harness };
}

function until(check: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      if (!check()) return;
      clearInterval(timer);
      resolve();
    }, 10);
  });
}

// Lines typed one by one, each after the output the previous one waits for.
function typed(io: { output: string[] }, steps: [line: string, waitFor?: string][]): ChatInput {
  return {
    lines: (async function* () {
      for (const [line, waitFor] of steps) {
        yield line;
        if (waitFor) await until(() => io.output.join('').includes(waitFor));
      }
    })(),
    prompt: () => {},
    close: () => {},
  };
}

test('status, start and stop talk to a running server', async () => {
  const { io, server } = await boot();
  expect(runningServer(io.env)?.schema).toBe(CARNET_SCHEMA_VERSION);
  expect(await serverStatus(io, false)).toBe(0);
  const text = io.output.join('');
  expect(text).toMatch(/running: pid \d+, version 0\.0\.0-test/);
  expect(text).toContain(server.socketPath);
  expect(text).toContain(`mcp: ${server.mcpUrl}`);
  io.output.length = 0;
  expect(await serverStatus(io, true)).toBe(0);
  expect(JSON.parse(io.output.join(''))).toMatchObject({ running: true, runners: 0 });
  io.output.length = 0;
  expect(await serverStart(io, false)).toBe(0);
  expect(io.output.join('')).toMatch(/^already running: pid/);
  io.output.length = 0;
  expect(await serverStart(io, true)).toBe(0);
  expect(JSON.parse(io.output.join(''))).toMatchObject({
    running: true,
    started: false,
    socketPath: server.socketPath,
  });
  io.output.length = 0;
  expect(await serverStop(io, false)).toBe(0);
  expect(runningServer(io.env)).toBeFalsy();
  await server.stopped;
  running.length = 0;
  io.output.length = 0;
  expect(await serverStatus(io, false)).toBe(1);
  expect(io.output.join('')).toBe('not running\n');
  expect(await serverStop(io, false)).toBe(0);
});

test('status and start show the harness binary and warn when it is too old', async () => {
  const { io } = await boot({
    name: 'Claude Code',
    path: '/opt/claude',
    version: '2.1.100',
    minimum: '2.1.345',
    source: 'env',
  });
  expect(await serverStatus(io, false)).toBe(0);
  expect(io.output.join('')).toContain(
    'claude-code: 2.1.100 (env, minimum 2.1.345), /opt/claude\n',
  );
  expect(io.errors.join('')).toBe(
    'warning: Claude Code 2.1.100 at /opt/claude is older than 2.1.345\n',
  );
  io.errors.length = 0;
  expect(await serverStart(io, false)).toBe(0);
  expect(io.errors.join('')).toContain('older than 2.1.345');
});

test('chat creates a server session, talks to its main, answers a permission', async () => {
  const { io, harness } = await boot();
  const input = typed(io, [
    ['hello', 'echo: hello'],
    ['ask rm -rf build', '? (y/s/n)'],
    ['y', 'allowed'],
    ['/quit'],
  ]);
  expect(
    await serverChat(io, { create: { workspace: 'shop', name: 'cache', temp: false } }, input),
  ).toBe(0);
  const output = io.output.join('');
  expect(output).toContain('session cache (shop)');
  expect(output).toContain('echo: hello');
  expect(output).toContain('allow runs `ask rm -rf build`? (y/s/n)');
  expect(harness.runners[0]?.sent.map((sent) => sent.text)).toEqual(['hello', 'ask rm -rf build']);

  io.output.length = 0;
  expect(await serverStatus(io, false)).toBe(0);
  expect(io.output.join('')).toContain('sessions: 1\n  cache\n');

  io.output.length = 0;
  expect(await serverStop(io, false)).toBe(1);
  expect(io.errors.join('')).toContain('1 session(s) still open');

  const closing = typed(io, [['/close']]);
  expect(await serverChat(io, { session: 'cache' }, closing)).toBe(0);
  expect(harness.runners[0]?.closed).toBe(true);

  io.output.length = 0;
  const again = typed(io, [['/quit']]);
  expect(await serverChat(io, { session: 'cache' }, again)).toBe(0);
  expect(io.output.join('')).toContain('session cache (shop)');
  expect(harness.runners[1]?.opts.sessionId).toBe(harness.runners[0]?.id);
});

// A harness whose permissions offer to be allowed for the session.
function withGrants(grants: string[]) {
  const harness = fakeHarness();
  const start = harness.start.bind(harness);
  harness.start = (opts) => {
    const runner = start(opts);
    const events = runner.events.bind(runner);
    runner.events = () =>
      (async function* () {
        for await (const event of events()) {
          yield event.type === 'permission' ? { ...event, sessionGrants: grants } : event;
        }
      })();
    return runner;
  };
  return harness;
}

test('chat offers allow for the session only when the permission has grants', async () => {
  const { io } = await boot(undefined, withGrants(['Bash(ask:*)']));
  const input = typed(io, [['ask go', '(y/s/n)'], ['s', 'allowed'], ['/quit']]);
  expect(
    await serverChat(io, { create: { workspace: 'shop', name: 'grants', temp: false } }, input),
  ).toBe(0);
  const output = io.output.join('');
  expect(output).toContain('s: also allow for the session: Bash(ask:*)');
  expect(output).not.toContain('? (y/n)');
});

test('chat prints AskUserQuestion, takes answers by number or text, and skips with n', async () => {
  const { io, harness } = await boot();
  const questions = JSON.stringify({
    questions: [
      {
        question: 'Keep the cron?',
        header: 'Cron',
        options: [{ label: 'keep' }, { label: 'drop' }],
      },
      { question: 'Which flags?', options: [{ label: 'a' }, { label: 'b' }], multiSelect: true },
    ],
  });
  const input = typed(io, [
    [`use AskUserQuestion ${questions}`, '1. keep'],
    ['2', 'Which flags?'],
    ['1,2', 'allowed'],
    [`use AskUserQuestion ${questions}`, '1. keep'],
    ['n', 'denied'],
    ['/quit'],
  ]);
  expect(
    await serverChat(io, { create: { workspace: 'shop', name: 'ask', temp: false } }, input),
  ).toBe(0);
  const output = io.output.join('');
  expect(output).toContain('[Cron] Keep the cron?');
  expect(output).toContain('2. drop');
  const [first] = [...harness.runners[0]!.answers.values()];
  expect(first).toEqual({ 0: 'drop', 1: ['a', 'b'] });
});

test('chat drops a permission answered by another client, and keeps slash commands', async () => {
  const { io, server, harness } = await boot();
  const other = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'gui' },
  });
  other.on('permission.requested', (event) => {
    void other.request('permission.resolve', { id: event.id, decision: 'allow' });
  });
  const input = typed(io, [
    ['ask go', '[permission allowed]'],
    ['hello', 'echo: hello'],
    ['/quit'],
  ]);
  expect(
    await serverChat(io, { create: { workspace: 'shop', name: 'two', temp: false } }, input),
  ).toBe(0);
  expect(harness.runners[0]?.sent.map((sent) => sent.text)).toEqual(['ask go', 'hello']);
  other.close();
});

test('chat shows a queued permission only once it reaches the head', async () => {
  const { io, server } = await boot();
  const other = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'gui' },
  });
  const question = JSON.stringify({
    questions: [{ question: 'Keep the cron?', options: [{ label: 'keep' }] }],
  });
  const input: ChatInput = {
    lines: (async function* () {
      await other.request('chat.send', {
        session: 'queue',
        target: { to: 'main' },
        text: `queue\nask first\nuse AskUserQuestion ${question}`,
      });
      await until(() => io.output.join('').includes('allow runs `ask first`?'));
      await vi.waitFor(async () => {
        const { runners } = await other.request('state.snapshot', {});
        expect(runners[0]!.permissions).toHaveLength(2);
      }, LONG);
      expect(io.output.join('')).not.toContain('Keep the cron?');
      yield 'y';
      await until(() => io.output.join('').includes('Keep the cron?'));
      yield '1';
      await until(() => (io.output.join('').match(/^allowed$/gm) ?? []).length === 2);
      yield '/quit';
    })(),
    prompt: () => {},
    close: () => {},
  };
  expect(
    await serverChat(io, { create: { workspace: 'shop', name: 'queue', temp: false } }, input),
  ).toBe(0);
  other.close();
});

test('chat says a turn failed and prompts again', async () => {
  const { io } = await boot();
  let prompts = 0;
  const steps = typed(io, [['fail now', '[turn failed]'], ['/quit']]);
  const input: ChatInput = {
    ...steps,
    prompt: () => {
      prompts += 1;
    },
  };
  expect(
    await serverChat(io, { create: { workspace: 'shop', name: 'broken', temp: false } }, input),
  ).toBe(0);
  expect(io.output.join('')).toContain('[turn failed]\n');
  // The first prompt, then the one after the failed turn.
  expect(prompts).toBe(2);
});

test('chat routes @agent, @all and /interrupt @agent, and prints agent lines with their name', async () => {
  const { io, server, harness } = await boot();
  expect(
    await serverChat(
      io,
      { create: { workspace: 'shop', name: 'cart', temp: false } },
      typed(io, [['/quit']]),
    ),
  ).toBe(0);
  const other = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'gui' },
  });
  const { agent } = await other.request('agent.create', {
    session: 'cart',
    name: 'look',
    task: 'Find where carts expire',
    kind: 'research',
    mode: 'cold',
    mission: 'Find where carts expire.',
  });
  const look = () => harness.runners.findLast((runner) => runner.opts.agent?.id === agent.id)!;
  await until(() => look().sent.length === 1);
  const main = harness.runners[0]!;
  const report = join(tempDirectory('report-'), 'look.md');
  writeFileSync(report, '## For the main\n\n- done\n');
  io.output.length = 0;
  const input = typed(io, [
    ['@look hello', '[look] echo: hello\n'],
    ['@all status?', '[look] echo: status?\n'],
    ['@nobody hi', 'echo: @nobody hi'],
    ['/interrupt @look'],
    [
      `@look call agent_done ${JSON.stringify({ name: 'look', report_path: report })}`,
      '[look] [ended: review',
    ],
    ['/quit'],
  ]);
  expect(await serverChat(io, { session: 'cart' }, input)).toBe(0);
  await until(() => main.sent.length === 2);
  const texts = harness.runners
    .filter((runner) => runner.opts.agent?.id === agent.id)
    .map((runner) => runner.sent.map((sent) => sent.text));
  // The interrupt pauses the agent: the next message starts it in another process.
  expect(texts).toEqual([
    [expect.any(String), 'hello', 'status?'],
    [expect.stringContaining('You were paused'), expect.stringContaining('call agent_done')],
  ]);
  // The main is told of the launch it did not make, ahead of the human's message.
  expect(main.sent.map((sent) => sent.text)).toEqual([
    expect.stringMatching(
      /^<rucher-context>\nagent look launched [^\n]*\n<\/rucher-context>\n\nstatus\?$/,
    ),
    '@nobody hi',
  ]);
  const output = io.output.join('');
  expect(output).toContain('</rucher-context>\n\nstatus?\n');
  expect(output).toContain('[look] [uses agent_done]\n');
  expect(output).toContain('[look] [ended: review]\n');
  other.close();
});

test('the interface of a new session: flag, then config, then claude-code', () => {
  const io = makeIo();
  createWorkspace('shop', { env: io.env });
  const carnet = openWorkspaceCarnet(loadWorkspace('shop', io.env), { env: io.env });
  expect(newSessionInterface(carnet, io)).toBe('claude-code');
  expect(newSessionInterface(carnet, io, 'rucher')).toBe('rucher');
  expect(() => newSessionInterface(carnet, io, 'cursor')).toThrow(/Unknown interface cursor/);
  const path = globalConfigPath(rucherPaths(io.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ interface: 'rucher' }));
  expect(newSessionInterface(carnet, io)).toBe('rucher');
  expect(newSessionInterface(carnet, io, 'claude-code')).toBe('claude-code');
  carnet.close();
});

test('no CLI module imports the server or the Agent SDK statically', () => {
  const root = join(import.meta.dirname, '..', 'src');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) =>
    file.endsWith('.ts'),
  );
  for (const file of files) {
    const source = readFileSync(join(root, file), 'utf8');
    expect(source, file).not.toMatch(/from '@rucher\/server'/);
    expect(source, file).not.toMatch(/from '@rucher\/harness-claude-code\/sdk'/);
    expect(source, file).not.toMatch(/claude-agent-sdk/);
  }
});

const built = join(import.meta.dirname, '..', 'dist', 'cli.mjs');

test.skipIf(!existsSync(built))(
  'the built entry loads the Agent SDK only through a lazy chunk',
  () => {
    expect(readFileSync(built, 'utf8')).not.toContain('claude-agent-sdk');
  },
);

test('version prints the CLI version and its protocol version', () => {
  const io = makeIo();
  expect(versionInfo(io, true)).toBe(0);
  const info = JSON.parse(io.output.join('')) as { version: string; protocolVersion: number };
  expect(info.version).toMatch(/^\d+\.\d+\.\d+/);
  expect(info.protocolVersion).toBe(PROTOCOL_VERSION);
});

// What a server of protocol 1 answers: its mismatch has no version nor runners.
async function olderServer(env: NodeJS.ProcessEnv, runners: number) {
  const path = serverSocketPath(env);
  mkdirSync(dirname(path), { recursive: true });
  const stops: unknown[] = [];
  const server = createServer((socket) => {
    const transport = socketTransport(socket);
    transport.onLine((line) => {
      const parsed = parseLine(line);
      if (parsed.kind !== 'request') return;
      const { id, method, params } = parsed.message;
      const asked = params as { protocolVersion?: number; force?: boolean };
      if (method === 'initialize' && asked.protocolVersion !== 1) {
        const data = { server: 1, client: asked.protocolVersion };
        const error = { code: ERROR_CODES.PROTOCOL_MISMATCH, message: 'mismatch', data };
        transport.send(encodeLine(failure(id, error)));
      } else if (method === 'initialize') {
        const info = { protocolVersion: 1, server: { name: 'rucher', version: '0.7.0-beta.2' } };
        transport.send(encodeLine(success(id, info)));
      } else if (method === 'server.stop') {
        stops.push(params);
        const stopping = runners === 0 || asked.force === true;
        if (stopping) server.close();
        transport.send(encodeLine(success(id, { stopping, runners })));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return { stops, close: () => server.close() };
}

test('stop speaks the protocol of an older server', async () => {
  const io = makeIo();
  const older = await olderServer(io.env, 2);
  expect(await serverStop(io, false)).toBe(1);
  expect(io.errors.join('')).toContain('2 session(s) still open');
  expect(await serverStop(io, true)).toBe(0);
  expect(io.output.join('')).toBe('stopping, closing 2 session(s)\n');
  expect(older.stops).toEqual([{ force: false }, { force: true }]);
});

// An older server holds the lock, over a database only a newer version has to migrate.
function underOlderServer(env: NodeJS.ProcessEnv): () => number {
  const path = databasePath(env);
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(readFileSync(new URL('../../core/tests/fixtures/v19.sql', import.meta.url), 'utf8'));
  db.close();
  mkdirSync(dirname(serverLockPath(env)), { recursive: true });
  const holder = { pid: process.ppid, pidStart: processStart(process.ppid) };
  writeFileSync(serverLockPath(env), JSON.stringify(holder));
  return () => {
    const read = new DatabaseSync(path, { readOnly: true });
    try {
      return (read.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    } finally {
      read.close();
    }
  };
}

test('status, stop and start reach an older server without migrating its database', async () => {
  const io = makeIo();
  const version = underOlderServer(io.env);
  const older = await olderServer(io.env, 2);

  expect(await serverStatus(io, false)).toBe(0);
  expect(io.output.join('')).toContain(`running: pid ${process.ppid}, protocol 1`);
  expect(await serverStart(io, true)).toBe(0);
  expect(await serverStop(io, true)).toBe(0);
  expect(older.stops).toEqual([{ force: false }, { force: true }]);
  expect(version()).toBe(19);
});

test('a server that holds the lock without answering is not said to be stopped', async () => {
  const io = makeIo();
  underOlderServer(io.env);

  expect(await serverStatus(io, false)).toBe(0);
  expect(io.output.join('')).toContain(`pid ${process.ppid} does not answer`);
  expect(io.output.join('')).toContain(`kill -9 ${process.ppid}`);
  expect(await serverStop(io, true)).toBe(1);
  expect(io.errors.join('')).toContain('nothing was stopped');
  expect(io.errors.join('')).toContain(`kill -9 ${process.ppid}`);
});

test('a server that accepts and never answers is soon said to be stuck, with the way out', async () => {
  const io = makeIo();
  underOlderServer(io.env);
  let asked = 0;
  const dropped: Promise<unknown>[] = [];
  const stuck = createServer({ allowHalfOpen: true }, (socket) => {
    socket.on('data', () => (asked += 1));
    // Writing only fails once the other side is fully closed, not just ended.
    dropped.push(
      new Promise((resolve) => {
        socket.on('error', resolve);
        socket.on('end', () => setImmediate(() => socket.write('late\n')));
      }),
    );
  });
  await new Promise<void>((resolve) => stuck.listen(serverSocketPath(io.env), resolve));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const answer = async (run: Promise<number>, count: number) => {
      await until(() => asked === count);
      await vi.advanceTimersByTimeAsync(5_000);
      return run;
    };
    expect(await answer(serverStatus(io, false), 1)).toBe(0);
    expect(io.output.join('')).toContain(`kill -9 ${process.ppid}`);
    expect(await answer(serverStatus(io, true), 2)).toBe(0);
    expect(JSON.parse(io.output.at(-1)!)).toEqual({
      running: true,
      answering: false,
      pid: process.ppid,
    });
    expect(await answer(serverStop(io, true), 3)).toBe(1);
    expect(io.errors.join('')).toContain(`kill -9 ${process.ppid}`);
    await Promise.all(dropped);
    expect(dropped).toHaveLength(3);
  } finally {
    vi.useRealTimers();
    stuck.close();
  }
});

test('a command that needs the server replaces an older one with no session open', async () => {
  const io = makeIo();
  const older = await olderServer(io.env, 0);
  const spawnNew = vi.fn(async () => {
    running.push(
      await startServer({
        env: io.env,
        version: '0.0.0-test',
        harness: () => fakeHarness(),
        history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
        idleMinutes: 0,
      }),
    );
  });
  const client = await connectServer(io, true, spawnNew);
  expect((await client.request('server.status', {})).version).toBe('0.0.0-test');
  client.close();
  expect(spawnNew).toHaveBeenCalledTimes(1);
  expect(older.stops).toEqual([{ force: false }]);
  expect(io.errors.join('')).toContain('older than this CLI: restarted');
});

test('a server that dies at start says why', async () => {
  const io = makeIo();
  const logPath = serverLogPath(io.env);
  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(logPath, 'error: of an earlier start\n');
  const spawnNew = () => {
    appendFileSync(logPath, 'warning: old claude\nerror: config.json: unknown key\n  fix it\n');
    return Promise.resolve();
  };
  await expect(connectServer(io, true, spawnNew)).rejects.toMatchObject({
    message: 'The Rucher server did not start: config.json: unknown key\n  fix it',
    hint: `see its log: ${logPath}`,
  });
}, 30_000);

test('an older server with sessions open is kept, and the error says how to close them', async () => {
  const io = makeIo();
  const older = await olderServer(io.env, 1);
  const spawnNew = vi.fn(() => Promise.resolve());
  await expect(connectServer(io, true, spawnNew)).rejects.toMatchObject({
    message: expect.stringContaining('1 session(s) open') as string,
    hint: expect.stringContaining('rucher server stop --force') as string,
  });
  expect(spawnNew).not.toHaveBeenCalled();
  older.close();
});
