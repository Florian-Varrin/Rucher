import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createWorkspace } from '@rucher/core';
import type { Client, EventPayload } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { rucherPaths } from '@rucher/system';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy } from './roomy.ts';
import { LONG } from '../../system/tests/patience.ts';

const stops: (() => unknown)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

async function boot({ enabled = true, capable = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-suggestion-'));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  createWorkspace('shop', { repos: [repo], env });
  const config = rucherPaths(env).config;
  mkdirSync(config, { recursive: true });
  if (enabled) {
    writeFileSync(
      join(config, 'config.json'),
      JSON.stringify({ sessions: { promptSuggestions: true } }),
    );
  }
  const harness = fakeHarness();
  harness.capabilities.promptSuggestions = capable;
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => harness,
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    decider: roomy,
  });
  stops.push(() => server.stop());
  const connect = async () => {
    const client = await connectOrSpawn({
      socketPath: server.socketPath,
      clientInfo: { name: 'test' },
    });
    stops.unshift(() => client.close());
    return client;
  };
  const client = await connect();
  const told: EventPayload<'prompt.suggestion'>[] = [];
  client.on('prompt.suggestion', (event) => told.push(event));
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const main = harness.runners[0]!;
  const send = (text: string) =>
    client.request('chat.send', { session: session.id, target: { to: 'main' }, text });
  const mainInfo = async (from: Client = client) => {
    const { runners } = await from.request('state.snapshot', { workspace: 'shop' });
    return runners.find((info) => info.agent === null)!;
  };
  // Events reach the client before the answer to a request made after them.
  const settle = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    await mainInfo();
  };
  const turn = async (text: string) => {
    await send(text);
    await vi.waitFor(async () => expect((await mainInfo()).activity).toBe('idle'), LONG);
  };
  const suggest = async (text: string) => {
    main.report({ type: 'suggestion', text });
    await settle();
  };
  return { client, connect, harness, session, main, told, send, mainInfo, settle, turn, suggest };
}

test("the main's suggestion reaches clients, a reload included, until a message goes out", async () => {
  const { connect, session, main, told, mainInfo, turn, suggest } = await boot();
  expect(main.opts.suggest).toBe(true);
  await turn('hello');
  await suggest('Run the tests');
  expect(told).toEqual([{ session: session.id, text: 'Run the tests' }]);
  expect((await mainInfo(await connect())).suggestion).toBe('Run the tests');

  await turn('again');
  expect(told.slice(1)).toEqual([{ session: session.id, text: null }]);
  expect(await mainInfo()).not.toHaveProperty('suggestion');
});

test('a suggestion behind a newer message or turn is dropped', async () => {
  const { main, told, send, mainInfo, settle, suggest } = await boot();
  main.holding = true;
  await send('hello');
  await suggest('during the turn');
  await send('queued');
  await main.read('prompt');
  await vi.waitFor(() => expect(main.sent).toHaveLength(2), LONG);
  await suggest('of the turn before');
  expect(told).toEqual([]);
  expect(await mainInfo()).not.toHaveProperty('suggestion');
  await main.read('prompt');
  await vi.waitFor(async () => expect((await mainInfo()).activity).toBe('idle'), LONG);
  await settle();
  expect(told).toEqual([]);
});

test('a turn the harness opens on its own withdraws the suggestion', async () => {
  const { main, told, mainInfo, turn, suggest, settle } = await boot();
  await turn('hello');
  await suggest('Commit');
  main.report({ type: 'delta', messageId: 'm', text: 'A task ended' });
  await settle();
  expect(told.map((event) => event.text)).toEqual(['Commit', null]);
  expect(await mainInfo()).not.toHaveProperty('suggestion');
});

test("an agent's runner is never asked for suggestions, and emits none", async () => {
  const { client, harness, session, told, settle } = await boot();
  await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  await vi.waitFor(() => expect(harness.runners).toHaveLength(2), LONG);
  const agent = harness.runners[1]!;
  expect(agent.opts).not.toHaveProperty('suggest');
  agent.report({ type: 'suggestion', text: 'unread' });
  await settle();
  expect(told).toEqual([]);
});

test.each([{ enabled: false }, { capable: false }])(
  'nothing is asked or told with %o',
  async (options) => {
    const { main, told, mainInfo, turn, suggest } = await boot(options);
    expect(main.opts).not.toHaveProperty('suggest');
    await turn('hello');
    await suggest('unasked');
    expect(told).toEqual([]);
    expect(await mainInfo()).not.toHaveProperty('suggestion');
  },
);

test('the model a turn begins with withdraws the suggestion, an effort alone does not', async () => {
  const { main, told, turn, suggest, settle } = await boot();
  await turn('hello');
  await suggest('Commit');
  main.report({ type: 'run', effort: 'high' });
  await settle();
  expect(told.map((event) => event.text)).toEqual(['Commit']);
  main.report({ type: 'run', model: 'fake' });
  await settle();
  expect(told.map((event) => event.text)).toEqual(['Commit', null]);
});

test('a compaction withdraws the suggestion, asked or started by the harness', async () => {
  const { client, session, main, told, mainInfo, turn, suggest, settle } = await boot();
  await turn('hello');
  await suggest('Commit');
  // A harness that says nothing before it compacts.
  main.compact = () => Promise.resolve();
  await client.request('chat.compact', { session: session.id, target: { to: 'main' } });
  await settle();
  expect(told.map((event) => event.text)).toEqual(['Commit', null]);
  expect(await mainInfo()).not.toHaveProperty('suggestion');

  await suggest('Push');
  main.report({ type: 'compacting', active: true });
  await suggest('during the compaction');
  expect(told.slice(2).map((event) => event.text)).toEqual(['Push', null]);
  expect(await mainInfo()).not.toHaveProperty('suggestion');
});

test("an agent's wake-up waiting on a held queue withdraws the suggestion", async () => {
  const { client, harness, session, main, told, send, mainInfo, settle, suggest } = await boot();
  await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  await vi.waitFor(() => expect(harness.runners).toHaveLength(2), LONG);
  await send('ask first');
  await client.request('chat.interrupt', { session: session.id, target: { to: 'main' } });
  await vi.waitFor(async () => expect((await mainInfo()).activity).toBe('idle'), LONG);
  await suggest('Commit');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'call pass_to_session {"name":"look","text":"Push now."}',
  });
  await vi.waitFor(() => expect(told.map((event) => event.text)).toEqual(['Commit', null]), LONG);
  await settle();
  expect(main.sent).toHaveLength(1);
  expect(await mainInfo()).toMatchObject({ held: true });
  expect(await mainInfo()).not.toHaveProperty('suggestion');
  await suggest('behind the wake-up');
  expect(told).toHaveLength(2);
});

test('a close withdraws the suggestion at once, and a resume starts without one', async () => {
  const { client, session, main, told, mainInfo, turn, suggest } = await boot();
  await turn('hello');
  await suggest('Commit');
  let stop!: () => void;
  main.closeGate = new Promise((resolve) => (stop = resolve));
  const closed = client.request('session.close', { session: session.id });
  await vi.waitFor(() => expect(told.map((event) => event.text)).toEqual(['Commit', null]), LONG);
  expect(await mainInfo()).not.toHaveProperty('suggestion');
  stop();
  await closed;
  await client.request('session.resume', { session: session.id });
  expect(await mainInfo()).not.toHaveProperty('suggestion');
});

test('a runner that stops on its own withdraws the suggestion', async () => {
  const { main, told, turn, suggest } = await boot();
  await turn('hello');
  await suggest('Commit');
  await main.close();
  await vi.waitFor(() => expect(told.map((event) => event.text)).toEqual(['Commit', null]), LONG);
});
