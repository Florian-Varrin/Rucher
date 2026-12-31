import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createWorkspace, interactiveHolder, openCarnetStore } from '@rucher/core';
import type { Client } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { type RunningServer, startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy } from './roomy.ts';
import { LONG } from '../../system/tests/patience.ts';

const TERM = 'c1a2b3c4-0000-4000-8000-00000000000a';

const stops: (() => unknown)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

async function boot(closeTimeoutMs?: number) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-detach-'));
  const env = { RUCHER_HOME: root, HOME: root, CLAUDE_CONFIG_DIR: join(root, 'claude') };
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  createWorkspace('shop', { repos: [repo], env });
  const harness = fakeHarness();
  // The message ids Claude Code wrote down.
  const transcript: string[] = [];
  const start = () =>
    startServer({
      env,
      version: '0.0.0-test',
      harness: () => harness,
      history: () =>
        Promise.resolve({
          messages: transcript.map((id) => ({ id, role: 'user' as const, text: '', context: [] })),
          start: 0,
          total: transcript.length,
        }),
      socketPath: join(root, 'run', 'server.sock'),
      pollMs: 20,
      idleMinutes: 0,
      decider: roomy,
      ...(closeTimeoutMs === undefined ? {} : { closeTimeoutMs }),
    });
  const server = await start();
  stops.push(() => server.stop());
  const store = openCarnetStore({ env });
  stops.push(() => store.close());
  return { env, server, harness, carnet: store.workspace('shop'), start, transcript };
}

async function connect(server: RunningServer): Promise<Client> {
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  stops.unshift(() => client.close());
  return client;
}

// A terminal's harness: a process of this test's own, which may ignore being asked to end.
async function terminal(stubborn = false): Promise<ChildProcess> {
  const ignore = stubborn ? "process.on('SIGTERM', () => {});" : '';
  const script = `${ignore} process.stdout.write('ready'); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
  stops.push(() => child.kill('SIGKILL'));
  await once(child.stdout!, 'data');
  return child;
}

async function terminalSession(
  carnet: Awaited<ReturnType<typeof boot>>['carnet'],
  stubborn = false,
) {
  carnet.sessions.create({
    id: TERM,
    kind: 'active',
    name: 'term',
    cwd: carnet.requireWorkspace().runDirectory,
  });
  const child = await terminal(stubborn);
  carnet.sessions.attach(TERM, interactiveHolder(child.pid!, new Date().toISOString()));
  return child;
}

async function served(client: Client) {
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'app',
    kind: 'active',
  });
  return session.id;
}

const say = (client: Client, session: string, text: string) =>
  client.request('chat.send', { session, target: { to: 'main' }, text });

test('detach goes from terminal to server and back on one conversation, queue and agents kept', async () => {
  const { server, harness, carnet } = await boot();
  const client = await connect(server);
  const child = await terminalSession(carnet);
  carnet.turn.start(TERM);
  carnet.agents.start(TERM, { name: 'cache', task: 't', kind: 'implement' });

  const asked = await client.request('session.detach', { session: 'term' });
  expect(asked.confirm).toBe(
    'Detaching term interrupts the running turn and the agent cache. Stopped agents keep their work.',
  );
  expect(child.signalCode).toBeNull();
  expect(carnet.sessions.require(TERM).attachedTo).not.toBeNull();

  const exited = once(child, 'exit');
  const left = await client.request('session.detach', { session: 'term', confirmed: true });
  await exited;
  expect(left.confirm).toBeUndefined();
  expect(left.session).toMatchObject({ attachedTo: null, interface: 'claude-code' });
  expect(left.session.can).toMatchObject({ takeOver: true, detach: false });
  expect(carnet.agents.require(TERM, 'cache').stopped).toMatchObject({
    cause: 'its session was detached',
  });

  await client.request('session.resume', { session: 'term', takeOver: true });
  await say(client, TERM, 'ask first');
  await say(client, TERM, 'later');
  await vi.waitFor(async () => {
    const confirm = (await client.request('session.detach', { session: 'term' })).confirm;
    expect(confirm).toBe(
      'Detaching term interrupts the running turn. 1 message waiting in the queue of term will not be sent in a terminal, only once Rucher holds it again: “later”.',
    );
  }, LONG);
  const back = await client.request('session.detach', { session: 'term', confirmed: true });
  expect(back.session).toMatchObject({
    attachedTo: null,
    interface: 'claude-code',
    mode: 'interactive',
  });
  expect(harness.runners[0]!.closed).toBe(true);
  expect(carnet.queue.list(TERM).map((row) => row.text)).toEqual(['later']);

  await client.request('session.resume', { session: 'term', takeOver: true });
  expect(harness.runners.map((runner) => runner.id)).toEqual([TERM, TERM]);
  await vi.waitFor(() => expect(sentTo(harness.runners[1]!)).toEqual(['later']), LONG);
  expect(carnet.queue.list(TERM)).toEqual([]);
});

const sentTo = (runner: { sent: { text: string }[] }) =>
  runner.sent.map((input) =>
    input.text.replace(/^<rucher-context>[\s\S]*?<\/rucher-context>\s*/, ''),
  );

// A session in a turn that holds `slipped`, not read.
async function slipped(closeTimeoutMs?: number) {
  const booted = await boot(closeTimeoutMs);
  const client = await connect(booted.server);
  const id = await served(client);
  const runner = booted.harness.runners[0]!;
  // Read, and its turn goes on: it asks a permission.
  await say(client, id, 'ask work');
  runner.holding = true;
  await client.request('chat.send', {
    session: id,
    target: { to: 'main' },
    text: 'slipped',
    mode: 'steer',
  });
  await vi.waitFor(() => expect(booted.carnet.queue.list(id)[0]?.state).toBe('forced'), LONG);
  return { ...booted, client, id, runner };
}

test('a message slipped into the turn and not read is named, kept and sent once', async () => {
  const { client, carnet, harness, id } = await slipped();
  const asked = await client.request('session.detach', { session: id });
  expect(asked.confirm).toContain('1 message waiting in the queue of app');
  expect(asked.confirm).toContain('“slipped”');
  await client.request('session.detach', { session: id, confirmed: true });
  expect(carnet.queue.list(id)).toMatchObject([{ text: 'slipped', state: 'queued' }]);

  await client.request('session.resume', { session: id, takeOver: true });
  await vi.waitFor(() => expect(sentTo(harness.runners[1]!)).toEqual(['slipped']), LONG);
  await say(client, id, 'next');
  await vi.waitFor(() => expect(sentTo(harness.runners[1]!)).toEqual(['slipped', 'next']), LONG);
});

test('Now on a message of a detached session takes it over and sends it once', async () => {
  const { client, carnet, harness, id } = await slipped();
  await client.request('session.detach', { session: id, confirmed: true });
  const messageId = carnet.queue.list(id)[0]!.id;
  await client.request('chat.moment', { session: id, messageId, moment: 'now' });
  await vi.waitFor(() => expect(sentTo(harness.runners[1]!)).toEqual(['slipped']), LONG);
});

test('what an agent has not read is named, and sent once the server holds the session again', async () => {
  const { server, harness } = await boot();
  const client = await connect(server);
  const id = await served(client);
  const { agent } = await client.request('agent.create', {
    session: id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const own = () => harness.runners.find((runner) => runner.opts.agent?.id === agent.id);
  await vi.waitFor(() => expect(own()).toBeDefined(), LONG);
  const tell = (text: string) =>
    client.request('chat.send', { session: id, target: { to: 'agent', name: 'look' }, text });
  await tell('ask first');
  own()!.holding = true;
  await tell('and the tests');
  const { confirm } = await client.request('session.detach', { session: id });
  expect(confirm).toContain(
    'Not yet read, sent once Rucher holds app again: “and the tests” to look.',
  );
  await client.request('session.detach', { session: id, confirmed: true });
  await client.request('session.resume', { session: id, takeOver: true });
  await vi.waitFor(
    () =>
      expect(
        harness.runners
          .filter((runner) => runner.opts.agent?.id === agent.id)
          .flatMap((runner, at) => (at === 0 ? [] : runner.sent.map((input) => input.text))),
      ).toContain('and the tests'),
    LONG,
  );
});

test('a session made in the server is detached for a terminal, its agents stopped', async () => {
  const { server, harness, carnet } = await boot();
  const client = await connect(server);
  const id = await served(client);
  const { agent } = await client.request('agent.create', {
    session: id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'call agent_update {"name":"look","status":"running"}',
  });
  await vi.waitFor(
    () => expect(harness.runners.some((runner) => runner.opts.agent?.id === agent.id)).toBe(true),
    LONG,
  );

  const asked = await client.request('session.detach', { session: id });
  expect(asked.confirm).toContain('the agent look');
  const { session } = await client.request('session.detach', { session: id, confirmed: true });
  expect(session).toMatchObject({ attachedTo: null, interface: 'claude-code' });
  expect(harness.runners.every((runner) => runner.closed)).toBe(true);
  expect(carnet.agents.require(id, 'look')).toMatchObject({
    status: 'running',
    stopped: { kind: 'down' },
  });
});

test('a runner that does not close keeps the session, until it does', async () => {
  const { server, harness, carnet } = await boot(200);
  const client = await connect(server);
  const id = await served(client);
  let open!: () => void;
  harness.runners[0]!.closeGate = new Promise((resolve) => (open = resolve));

  const first = client.request('session.detach', { session: id });
  const second = client.request('session.detach', { session: id });
  const resumed = client.request('session.resume', { session: id });
  await expect(resumed).rejects.toThrow(/is closing/);
  for (const call of [first, second]) {
    await expect(call).rejects.toMatchObject({
      message: 'Session app stays attached: its process did not close within 0 s',
      data: { code: 'DETACH_REFUSED' },
    });
  }
  expect(carnet.sessions.require(id)).toMatchObject({
    attachedTo: { kind: 'server' },
    interface: 'rucher',
  });
  await expect(say(client, id, 'hi')).rejects.toThrow(/is closing/);

  open();
  await vi.waitFor(
    () =>
      expect(carnet.sessions.require(id)).toMatchObject({
        attachedTo: null,
        interface: 'claude-code',
      }),
    LONG,
  );
});

test('two detaches at once signal one terminal and both succeed', async () => {
  const { server, carnet } = await boot();
  const client = await connect(server);
  await terminalSession(carnet);
  const calls = await Promise.all([
    client.request('session.detach', { session: 'term' }),
    client.request('session.detach', { session: 'term' }),
  ]);
  for (const { session } of calls) expect(session.attachedTo).toBeNull();
  await expect(client.request('session.detach', { session: 'term' })).rejects.toThrow(
    'is not attached to any process',
  );
});

test('a terminal that ignores the request stays attached, across a server restart', async () => {
  const { server, carnet, start } = await boot(200);
  const client = await connect(server);
  const child = await terminalSession(carnet, true);
  await expect(client.request('session.detach', { session: 'term' })).rejects.toThrow(
    `Session term stays attached: process ${child.pid} did not end`,
  );
  expect(child.signalCode).toBeNull();
  await expect(
    client.request('session.resume', { session: 'term', takeOver: true }),
  ).rejects.toMatchObject({ data: { code: 'ATTACHED' } });

  const cut = client.request('session.detach', { session: 'term' }).catch(() => undefined);
  client.close();
  await server.stop();
  await cut;
  const again = await start();
  stops.unshift(() => again.stop());
  const next = await connect(again);
  expect(carnet.sessions.require(TERM).attachedTo).toMatchObject({ pid: child.pid });
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
  const { session } = await next.request('session.detach', { session: 'term' });
  expect(session.attachedTo).toBeNull();
});

test('a server stopped in the middle of a detach leaves the session to the terminal', async () => {
  const { server, harness, carnet, start } = await boot(200);
  const client = await connect(server);
  const id = await served(client);
  harness.runners[0]!.closeGate = new Promise(() => {});
  await expect(client.request('session.detach', { session: id })).rejects.toThrow(/stays attached/);
  client.close();
  await server.stop();
  expect(carnet.sessions.require(id)).toMatchObject({
    attachedTo: null,
    interface: 'claude-code',
    mode: 'interactive',
  });
  const again = await start();
  stops.unshift(() => again.stop());
  const next = await connect(again);
  await next.request('session.resume', { session: id, takeOver: true });
  expect(harness.runners.at(-1)!.id).toBe(id);
});

// Claude Code still starting holds what it was sent: nothing is read.
async function starting() {
  const booted = await boot();
  const client = await connect(booted.server);
  const id = await served(client);
  booted.harness.runners[0]!.booting = [];
  return { ...booted, client, id };
}

const reattach = async (client: Client, id: string) => {
  await client.request('session.detach', { session: id, confirmed: true });
  await client.request('session.resume', { session: id, takeOver: true });
};

test('a message sent to an idle main and not read yet survives a detach, sent once', async () => {
  const { client, carnet, harness, id } = await starting();
  await say(client, id, 'first');
  const asked = await client.request('session.detach', { session: id });
  expect(asked.confirm).toContain('“first”');
  await reattach(client, id);
  await vi.waitFor(() => expect(sentTo(harness.runners[1]!)).toEqual(['first']), LONG);
  await vi.waitFor(() => expect(carnet.queue.list(id)).toEqual([]), LONG);
});

test('what was told with an unread message is told again with it, and once only when read', async () => {
  const { client, carnet, harness, id } = await starting();
  await client.request('agent.create', {
    session: id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const told = (runner: { sent: { text: string }[]; opts: { agent?: unknown } }) =>
    runner.sent.map((input) => input.text.includes('look launched'));
  const mains = () => harness.runners.filter((runner) => !runner.opts.agent);
  await say(client, id, 'first');
  expect(told(mains()[0]!)).toEqual([true]);
  await reattach(client, id);
  await vi.waitFor(() => expect(told(mains()[1]!)).toEqual([true]), LONG);
  await vi.waitFor(() => expect(carnet.queue.list(id)).toEqual([]), LONG);
  await reattach(client, id);
  await say(client, id, 'next');
  await vi.waitFor(() => expect(told(mains()[2]!)).toEqual([false]), LONG);
});

test('a waiting message a take-over sends is kept until the model reads it', async () => {
  const { client, carnet, harness, id } = await starting();
  await say(client, id, 'first');
  await say(client, id, 'second');
  await client.request('session.detach', { session: id, confirmed: true });
  // The next one is still starting too when it is handed the first.
  harness.bootsSlowly = true;
  await client.request('session.resume', { session: id, takeOver: true });
  await vi.waitFor(() => expect(sentTo(harness.runners[1]!)).toEqual(['first']), LONG);
  delete harness.bootsSlowly;
  await reattach(client, id);
  await vi.waitFor(() => expect(sentTo(harness.runners[2]!)).toEqual(['first', 'second']), LONG);
  await vi.waitFor(() => expect(carnet.queue.list(id)).toEqual([]), LONG);
});

test('a message the transcript holds is not sent again', async () => {
  const { client, carnet, harness, id, transcript } = await starting();
  await say(client, id, 'first');
  transcript.push(carnet.queue.list(id)[0]!.id);
  await reattach(client, id);
  expect(carnet.queue.list(id)).toEqual([]);
  await say(client, id, 'next');
  await vi.waitFor(() => expect(sentTo(harness.runners[1]!)).toEqual(['next']), LONG);
});

test('a close and a process that dies keep the unread message too', async () => {
  const { client, carnet, harness, id } = await starting();
  await say(client, id, 'first');
  await client.request('session.close', { session: id });
  await vi.waitFor(
    () => expect(carnet.queue.list(id)).toMatchObject([{ text: 'first', state: 'queued' }]),
    LONG,
  );
  await client.request('session.resume', { session: id });
  harness.runners[1]!.booting = [];
  await say(client, id, 'second');
  await harness.runners[1]!.boot('claude exited');
  await vi.waitFor(
    () =>
      expect(carnet.queue.list(id).map((row) => [row.text, row.state])).toEqual([
        ['second', 'queued'],
        ['first', 'queued'],
      ]),
    LONG,
  );
});

test('a server stop closes its sessions together', async () => {
  const { server, harness } = await boot();
  const client = await connect(server);
  for (const name of ['one', 'two', 'three', 'four']) {
    await client.request('session.create', { workspace: 'shop', name, kind: 'active' });
  }
  let closing = 0;
  let allClosing = () => {};
  const together = new Promise<void>((resolve) => (allClosing = resolve));
  for (const runner of harness.runners) {
    const close = runner.close.bind(runner);
    runner.close = async () => {
      closing += 1;
      if (closing === 4) allClosing();
      await together;
      await close();
    };
  }
  client.close();
  await server.stop();
  expect(closing).toBe(4);
});
