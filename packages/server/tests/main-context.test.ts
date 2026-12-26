import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { createWorkspace } from '@rucher/core';
import type { Client, EventName, EventPayload } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { type MainChannel, startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy } from './roomy.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function home() {
  const root = mkdtempSync(join(tmpdir(), 'rucher-main-context-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  createWorkspace('shop', { repos: [repo], env });
  return { root, env };
}

async function serve(root: string, env: NodeJS.ProcessEnv) {
  const harness = fakeHarness();
  let channel: MainChannel | undefined;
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
    log: { path: join(root, 'server.log'), write: () => undefined },
  });
  const stop = () => server.stop();
  cleanups.unshift(stop);
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'gui' },
  });
  const close = () => client.close();
  cleanups.unshift(close);
  return {
    harness,
    client,
    channel: channel!,
    stop: async () => {
      cleanups.splice(cleanups.indexOf(close), 1);
      cleanups.splice(cleanups.indexOf(stop), 1);
      client.close();
      await server.stop();
    },
  };
}

async function boot() {
  const { root, env } = home();
  const served = await serve(root, env);
  const { session } = await served.client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const report = (name: string, body = '## For the main\n\n- done\n') => {
    const path = join(root, `${name}.md`);
    writeFileSync(path, body);
    return path;
  };
  return { ...served, root, env, session, main: served.harness.runners[0]!, report };
}

function next<E extends EventName>(
  client: Client,
  event: E,
  match: (payload: EventPayload<E>) => boolean = () => true,
): Promise<EventPayload<E>> {
  return new Promise((resolve) => {
    const off = client.on(event, (payload) => {
      if (!match(payload)) return;
      off();
      resolve(payload);
    });
  });
}

const call = (tool: string, args: Record<string, unknown>) =>
  `call ${tool} ${JSON.stringify(args)}`;

async function finish(
  client: Client,
  session: string,
  name: string,
  args: Record<string, unknown>,
): Promise<void> {
  const done = next(client, 'agent.done', (payload) => payload.agent === name);
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name },
    text: call('agent_done', { name, ...args }),
  });
  await done;
}

test("an agent launched from a client and its end reach the main with the human's next message only", async () => {
  const { client, session, main, report } = await boot();
  await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Find where carts expire',
    kind: 'research',
    mode: 'cold',
    mission: 'Find where carts expire.',
  });
  await finish(client, session.id, 'look', { report_path: report('look') });
  expect(main.sent).toEqual([]);

  const delivered = next(client, 'main.context');
  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'hi' });
  const line = (await delivered).lines[0]!;
  expect(line).toMatch(
    /^agent look launched by the human \(gui\) · research · cold · task: Find where carts expire; then messaged by the human \(gui\) · call agent_done .*…; then ended · review · waits on the human$/,
  );
  expect(main.sent[0]?.text).toBe(`<rucher-context>\n${line}\n</rucher-context>\n\nhi`);
  expect(await delivered).toMatchObject({
    session: session.id,
    via: 'prompt',
    messageId: main.sent[0]!.id,
  });

  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'again' });
  expect(main.sent[1]?.text).toBe('again');
});

test("the main's own agent_create is not queued", async () => {
  const { client, session, main } = await boot();
  const answered = next(
    client,
    'chat.message',
    (payload) => payload.agent === undefined && payload.text.includes('ttl'),
  );
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: call('agent_create', { name: 'ttl', task: 'Plan the ttl', kind: 'plan', cold: true }),
  });
  await answered;
  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'next' });
  expect(main.sent.at(-1)?.text).toBe('next');
});

test('an inject and a discussion from a client are queued; a blocked end says why', async () => {
  const { client, session, main, report } = await boot();
  await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Look',
    kind: 'plan',
    mode: 'cold',
    mission: 'Look.',
  });
  await finish(client, session.id, 'look', {
    report_path: report('look', '## For the main\n\n- carts expire in cron.ts\n'),
    questions: [{ text: 'Keep the cron?', recommendation: 'Yes' }],
  });
  await client.request('agent.inject', { session: session.id, agent: 'look', full: true });
  await client.request('questions.answer', {
    session: session.id,
    agent: 'look',
    answers: [{ n: 1, answer: 'discuss' }],
  });
  await client.request('agent.create', {
    session: session.id,
    name: 'probe',
    task: 'Probe',
    kind: 'research',
    mode: 'cold',
    mission: 'Probe.',
  });
  await finish(client, session.id, 'probe', {
    report_path: report('probe'),
    blocked: { on: 'environment', cause: 'redis down', tried: 'ping' },
  });

  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'hi' });
  const text = main.sent[0]!.text;
  expect(text).toContain('agent look launched');
  expect(text).toContain('ended · answer · 1 question · waits on the human');
  expect(text).toContain('report injected by the human (gui) (full report), below');
  expect(text).toContain('carts expire in cron.ts');
  expect(text).toContain('question 1/1 is being discussed by the supervisor with');
  expect(text).toContain('agent probe launched');
  expect(text).toContain('blocked: redis down · waits on the human');
});

test('a promote and a Modify from a client are queued for the main', async () => {
  const { client, session, main, report } = await boot();
  await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Look',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  await finish(client, session.id, 'look', { report_path: report('look') });
  await client.request('agent.promote', {
    session: session.id,
    agent: 'look',
    kind: 'plan',
    mode: 'cold',
    mission: 'Plan it.',
  });
  await client.request('agent.modify', {
    session: session.id,
    agent: 'look-2',
    text: 'Keep the cron.',
  });
  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'hi' });
  const text = main.sent[0]!.text;
  expect(text).toContain('promoted by the human (gui) · plan · cold · replaces look');
  expect(text).toContain('modified by the human (gui) · Keep the cron.');
});

test('a line leaves the queue once, whatever the route, even across a server restart', async () => {
  const { client, session, channel, stop, root, env, main } = await boot();
  const create = (target: Client, name: string) =>
    target.request('agent.create', {
      session: session.id,
      name,
      task: name,
      kind: 'research',
      mode: 'cold',
      mission: `${name}.`,
    });
  await create(client, 'first');
  const delivered = next(client, 'main.context');
  expect(channel.context(session.id, 'tool')).toContain('agent first launched');
  expect(await delivered).toMatchObject({ via: 'tool-result' });
  expect(channel.context(session.id, 'tool')).toBeUndefined();
  await create(client, 'second');
  expect(main.sent).toEqual([]);
  await stop();

  const again = await serve(root, env);
  const after = again.channel.context(session.id, 'compaction')!;
  expect(after).toContain('agent second launched');
  expect(after).not.toContain('agent first launched');
  expect(again.channel.context(session.id, 'compaction')).toBeUndefined();
});

test('lines sent with a queued message are told when it is read, and wait again if it is taken back', async () => {
  const { client, session, main } = await boot();
  const told: string[][] = [];
  client.on('main.context', (event) => told.push(event.lines));
  const send = (text: string, messageId: string) =>
    client.request('chat.send', {
      session: session.id,
      target: { to: 'main' },
      text,
      messageId,
      mode: 'steer',
    });
  await send('ask first', randomUUID());
  await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Find where carts expire',
    kind: 'research',
    mode: 'cold',
    mission: 'Find where carts expire.',
  });
  main.holding = true;
  const messageId = randomUUID();
  await send('second', messageId);
  expect(main.sent.at(-1)?.text).toContain('agent look launched');
  await client.request('chat.withdraw', { session: session.id, messageId });
  expect(told).toEqual([]);

  const context = next(client, 'main.context');
  await send('third', randomUUID());
  expect(main.sent.at(-1)?.text).toContain('agent look launched');
  await main.read('mid-turn');
  expect((await context).lines[0]).toContain('agent look launched');
  expect(told).toHaveLength(1);
});

test('a command of the harness goes out as typed, and the context waits for the next message', async () => {
  const { client, session, main } = await boot();
  await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Find where carts expire',
    kind: 'research',
    mode: 'cold',
    mission: 'Find where carts expire.',
  });
  const send = (text: string) =>
    client.request('chat.send', { session: session.id, target: { to: 'main' }, text });
  await send('/shop:release 1.2');
  expect(main.sent.at(-1)?.text).toBe('/shop:release 1.2');
  await send('/srv/shop/cart.ts is wrong');
  expect(main.sent.at(-1)?.text).toMatch(
    /agent look launched[\s\S]*\/srv\/shop\/cart\.ts is wrong$/,
  );
});
