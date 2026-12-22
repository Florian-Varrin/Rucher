import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { createWorkspace } from '@rucher/core';
import type { Client, EventName, EventPayload } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function boot(history?: Parameters<typeof startServer>[0]['history']) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-log-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      stdio: 'ignore',
    });
  git('init', '-q', '-b', 'develop');
  writeFileSync(join(repo, 'README.md'), 'shop\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  createWorkspace('shop', { repos: [repo], env });
  const harness = fakeHarness();
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => harness,
    history: history ?? (() => Promise.resolve({ messages: [], start: 0, total: 0 })),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    closeTimeoutMs: 1_000,
    log: { path: join(root, 'server.log'), write: () => undefined },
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
  await client.request('state.subscribe', {});
  return { root, client, session };
}

function next<E extends EventName>(
  client: Client,
  event: E,
  match: (payload: EventPayload<E>) => boolean,
): Promise<EventPayload<E>> {
  return new Promise((resolve) => {
    const off = client.on(event, (payload) => {
      if (!match(payload)) return;
      off();
      resolve(payload);
    });
  });
}

const PLAN = `## Understanding

Carts never expire.

## Plan

1. Add an expiry to carts.

## Decisions

1. How long does a cart live?
`;

const lineOf = (client: Client, text: RegExp) =>
  next(client, 'chat.message', (payload) => payload.kind === 'agent' && text.test(payload.text));

test("the agents' log reaches the main's chat as lines, then the history, and a wait raises attention", async () => {
  const { root, client, session } = await boot();
  const launched = lineOf(client, /^launched/);
  await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts after a day',
    kind: 'plan',
    mode: 'cold',
    mission: 'Plan the cart expiry',
  });
  expect(await launched).toMatchObject({
    session: session.id,
    kind: 'agent',
    about: 'ttl',
    text: 'launched · plan',
  });

  const path = join(root, 'plan.md');
  writeFileSync(path, PLAN);
  const finished = lineOf(client, /^finished/);
  const waiting = next(client, 'attention', (payload) => payload.reason === 'waiting');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'ttl' },
    text: `call agent_done ${JSON.stringify({
      name: 'ttl',
      report_path: path,
      questions: [{ text: 'How long does a cart live?', recommendation: 'A day' }],
    })}`,
  });
  const line = await finished;
  expect(line).toMatchObject({ about: 'ttl' });
  expect(line.kind === 'agent' && line.text).toMatch(
    /^finished · 1 question to answer · report .*ttl-1\.md$/,
  );
  expect(await waiting).toEqual({
    session: session.id,
    agent: 'ttl',
    reason: 'waiting',
    title: 'Waiting on supervisor',
    body: 'ttl',
  });

  const closed = lineOf(client, /^closed/);
  await client.request('agent.close', { session: session.id, agent: 'ttl' });
  await closed;

  const main = await client.request('chat.history', { session: session.id });
  expect(main.messages.map((entry) => entry.text)).toEqual([
    'launched · plan',
    expect.stringMatching(/^call agent_done .* → ttl$/),
    expect.stringMatching(/^finished · 1 question to answer · report /),
    'closed',
  ]);
  expect(main.messages.map((entry) => [entry.kind, entry.about])).toEqual([
    ['agent', 'ttl'],
    ['reply', undefined],
    ['agent', 'ttl'],
    ['agent', 'ttl'],
  ]);
  expect(main.messages[0]?.at).toMatch(/^\d{4}-/);
  const agentOnly = await client.request('chat.history', { session: session.id, agent: 'ttl' });
  expect(agentOnly.messages).toEqual([]);
});

test('a permission an agent asks raises attention', async () => {
  const { client, session } = await boot();
  await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts after a day',
    kind: 'implement',
    mode: 'cold',
    mission: 'Make carts expire.',
  });
  const permission = next(client, 'attention', (payload) => payload.reason === 'permission');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'ttl' },
    text: 'ask pnpm add ioredis',
  });
  expect(await permission).toMatchObject({
    session: session.id,
    agent: 'ttl',
    title: 'Permission requested',
    body: 'ttl · Bash',
  });
});

test("the main's permission is told under the session's name", async () => {
  const { client, session } = await boot();
  const permission = next(client, 'attention', (payload) => payload.reason === 'permission');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: 'ask pnpm add ioredis',
  });
  expect(await permission).toMatchObject({
    session: session.id,
    title: 'Permission requested',
    body: 'cart · Bash',
  });
});

test('a question the main asks raises attention', async () => {
  const { client, session } = await boot();
  const question = next(client, 'attention', (payload) => payload.reason === 'question');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: `use AskUserQuestion ${JSON.stringify({
      questions: [{ question: 'Which client?', header: 'Client', options: [] }],
    })}`,
  });
  expect(await question).toMatchObject({
    session: session.id,
    title: 'Question asked',
    body: 'cart',
  });
});

test('the main history merges the lines into the conversation by time, and takes one as a cursor', async () => {
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  const messages = [
    { id: 'u1', role: 'user' as const, text: 'go', at: at(-60_000), context: [] },
    { id: 'a1', role: 'assistant' as const, text: 'done', at: at(60_000), context: [] },
  ];
  const { client, session } = await boot((_ref, _cwd, query) => {
    const cursor = messages.findIndex((entry) => entry.id === (query.before ?? query.after));
    if (query.after !== undefined && cursor >= 0) {
      return Promise.resolve({
        messages: messages.slice(cursor + 1, cursor + 1 + (query.afterMax ?? query.limit)),
        start: cursor + 1,
        total: messages.length,
      });
    }
    return Promise.resolve({ messages, start: 0, total: messages.length });
  });
  const launched = lineOf(client, /^launched/);
  await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts after a day',
    kind: 'plan',
    mode: 'cold',
    mission: 'Plan the cart expiry',
  });
  await launched;
  const page = await client.request('chat.history', { session: session.id });
  expect(page.messages.map((entry) => entry.kind ?? entry.id)).toEqual(['u1', 'agent', 'a1']);
  const id = page.messages[1]!.id;
  const after = await client.request('chat.history', { session: session.id, after: id });
  expect(after.messages.map((entry) => entry.id)).toEqual(['a1']);
});

test("an agent's line names its job once it has closed, live and in the history", async () => {
  const { client, session } = await boot();
  const launched = lineOf(client, /^launched/);
  await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts after a day',
    kind: 'research',
    mode: 'cold',
    mission: 'Find how carts expire',
    job: 'Cart expiry',
  });
  expect(await launched).toMatchObject({ jobTitle: 'Cart expiry' });
  const closed = lineOf(client, /^closed/);
  await client.request('agent.close', { session: session.id, agent: 'ttl' });
  expect(await closed).toMatchObject({ jobTitle: 'Cart expiry' });
  const { messages } = await client.request('chat.history', { session: session.id });
  expect(messages.filter((message) => message.kind === 'agent').map((one) => one.jobTitle)).toEqual(
    expect.arrayContaining(['Cart expiry']),
  );
});
