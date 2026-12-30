import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { createWorkspace, openCarnetStore } from '@rucher/core';
import type { Client, EventName, EventPayload } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy } from './roomy.ts';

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
    decider: roomy,
    wakeDelayMs: 200,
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

// The job line told when its latest event reads `text`.
const lineOf = async (client: Client, text: RegExp) => {
  const { line } = await next(client, 'job.changed', (payload) =>
    text.test(payload.line.events.at(-1)!.text),
  );
  return line;
};

test("the agents' log reaches the main's chat as lines, then the history, and a wait raises attention", async () => {
  const { root, client, session } = await boot();
  const launched = lineOf(client, /^is planning/);
  await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts after a day',
    kind: 'plan',
    mode: 'cold',
    mission: 'Plan the cart expiry',
  });
  const first = await launched;
  expect(first).toMatchObject({
    text: 'ttl is planning',
    events: [{ agent: 'ttl', text: 'is planning' }],
  });
  expect(first.id).toBe(`job-${first.job}`);

  const path = join(root, 'plan.md');
  writeFileSync(path, PLAN);
  const finished = lineOf(client, /^has 1 question/);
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
  expect(line).toMatchObject({ id: first.id, at: first.at, text: 'ttl has 1 question' });
  expect(line.events.at(-1)!.text).toMatch(/^has 1 question · report .*ttl-1\.md$/);
  expect(await waiting).toEqual({
    session: session.id,
    agent: 'ttl',
    reason: 'waiting',
    title: 'Waiting on you',
    body: 'ttl',
  });

  const closed = lineOf(client, /^closed/);
  await client.request('agent.close', { session: session.id, agent: 'ttl' });
  await closed;

  const main = await client.request('chat.history', { session: session.id });
  expect(main.messages.map((entry) => [entry.kind, entry.id])).toEqual([
    ['job', first.id],
    ['job', expect.stringMatching(/^act-/)],
    ['reply', expect.any(String)],
    ['reply', expect.any(String)],
  ]);
  expect(main.messages[0]?.at).toBe(first.at);
  expect(main.jobs).toMatchObject([
    {
      id: first.id,
      text: 'ttl has 1 question',
      events: [{ text: 'is planning' }, {}, { text: 'closed' }],
    },
  ]);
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
  const launched = lineOf(client, /^is planning/);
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
  expect(page.messages.map((entry) => entry.kind ?? entry.id)).toEqual(['u1', 'job', 'job', 'a1']);
  const id = page.messages[1]!.id;
  const after = await client.request('chat.history', { session: session.id, after: id });
  expect(after.messages.map((entry) => entry.id)).toEqual([page.messages[2]!.id, 'a1']);
});

test("a job's line keeps its title once its agent has closed, live and in the history", async () => {
  const { client, session } = await boot();
  const launched = lineOf(client, /^is researching/);
  await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts after a day',
    kind: 'research',
    mode: 'cold',
    mission: 'Find how carts expire',
    job: 'Cart expiry',
  });
  expect(await launched).toMatchObject({ title: 'Cart expiry' });
  const closed = lineOf(client, /^closed/);
  await client.request('agent.close', { session: session.id, agent: 'ttl' });
  expect(await closed).toMatchObject({ title: 'Cart expiry' });
  const { jobs } = await client.request('chat.history', { session: session.id });
  expect(jobs).toMatchObject([{ title: 'Cart expiry' }]);
});

test("a job's line stays where its job was opened once its first events are purged", async () => {
  const messages: { id: string; role: 'assistant'; text: string; at: string; context: [] }[] = [];
  const say = async (id: string) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    messages.push({
      id,
      role: 'assistant',
      text: id,
      at: new Date().toISOString(),
      context: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  const { root, client, session } = await boot(() =>
    Promise.resolve({ messages, start: 0, total: messages.length }),
  );
  await say('launch-call');
  const launched = lineOf(client, /^is researching/);
  await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts after a day',
    kind: 'research',
    mode: 'cold',
    mission: 'Find how carts expire',
  });
  const first = await launched;
  await say('answer');
  const order = async () =>
    (await client.request('chat.history', { session: session.id })).messages.map(
      (entry) => entry.id,
    );
  const act = expect.stringMatching(/^act-/);
  expect(await order()).toEqual(['launch-call', first.id, act, 'answer']);

  const store = openCarnetStore({ env: { RUCHER_HOME: root, HOME: root } });
  cleanups.unshift(() => store.close());
  store.db.prepare('DELETE FROM agent_lines WHERE id = ?').run(first.events[0]!.id);
  const closed = lineOf(client, /^closed/);
  await client.request('agent.close', { session: session.id, agent: 'ttl' });
  expect(await closed).toMatchObject({ id: first.id, at: first.at, events: [{ text: 'closed' }] });
  expect(await order()).toEqual(['launch-call', first.id, act, 'answer', expect.any(String)]);
});
