import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { createWorkspace } from '@rucher/core';
import { rucherPaths } from '@rucher/system';
import { type Client, type EventName, type EventPayload, LATER } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy } from './roomy.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function boot() {
  const root = mkdtempSync(join(tmpdir(), 'rucher-views-'));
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
  writeFileSync(
    join(rucherPaths(env).config, 'config.json'),
    JSON.stringify({ autonomy: { gestures: { question: 'human', triage: 'human' } } }),
  );
  const harness = fakeHarness();
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => harness,
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    decider: roomy,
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
  return { root, harness, client, session };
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

async function snapshotOf(client: Client, session: string) {
  const { workspaces } = await client.request('state.snapshot', { workspace: 'shop' });
  return workspaces[0]!.sessions.find((one) => one.id === session)!;
}

test('the snapshot carries the session rules and the agent lines a client shows as they are', async () => {
  const { root, client, session } = await boot();
  expect(session).toMatchObject({
    mode: 'server',
    attachedTo: { kind: 'server' },
    title: 'cart [rucher]',
    runTag: expect.toSatisfy((tag: unknown) => tag === null || typeof tag === 'string'),
    waitingCount: 0,
    can: {
      resume: false,
      takeOver: false,
      close: true,
      archive: true,
      message: true,
      compact: true,
    },
  });

  const created = await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts after a day',
    kind: 'feature',
    mode: 'cold',
    mission: 'Plan the cart expiry',
  });
  const running = (await snapshotOf(client, session.id)).agents.find((one) => one.name === 'ttl')!;
  expect(running.step).toMatchObject({
    run: created.step!.run.id,
    index: 0,
    of: created.step!.run.steps.length,
    workflow: 'feature',
  });
  expect(running.runTag).toMatch(/^cc·/);

  const path = join(root, 'plan.md');
  writeFileSync(path, PLAN);
  const done = next(client, 'agent.done', (payload) => payload.agent === 'ttl');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'ttl' },
    text: `call agent_done ${JSON.stringify({
      name: 'ttl',
      report_path: path,
      questions: [{ text: 'How long does a cart live?', recommendation: 'A day' }],
    })}`,
  });
  await done;

  const waiting = await snapshotOf(client, session.id);
  expect(waiting.waitingCount).toBe(1);
  expect(waiting.waiting.map((one) => [one.name, one.actionText])).toEqual([
    ['ttl', 'validate · 1 question'],
  ]);

  const { agents } = await client.request('agent.list', { session: session.id });
  expect(agents[0]).toMatchObject({ name: 'ttl', actionText: 'validate · 1 question' });
  expect(agents[0]?.step).toMatchObject({ workflow: 'feature', index: 0 });

  const listed = await client.request('session.list', { workspace: 'shop' });
  expect(listed.sessions.find((one) => one.id === session.id)).toMatchObject({
    title: 'cart [rucher]',
    runTag: session.runTag,
    waitingCount: 1,
    can: { message: true, close: true },
  });

  await client.request('session.close', { session: session.id });
  const closed = await snapshotOf(client, session.id);
  expect(closed.attachedTo).toBeNull();
  expect(closed.can).toMatchObject({ resume: true, close: false, message: true, takeOver: false });
});

test('a question lists its options with the recommended one first and Later last', async () => {
  const { root, client, session } = await boot();
  await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts after a day',
    kind: 'plan',
    mode: 'cold',
    mission: 'Plan the cart expiry',
  });
  const path = join(root, 'plan.md');
  writeFileSync(path, PLAN);
  const done = next(client, 'agent.done', (payload) => payload.agent === 'ttl');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'ttl' },
    text: `call agent_done ${JSON.stringify({
      name: 'ttl',
      report_path: path,
      questions: [
        { text: 'How long does a cart live?', recommendation: 'A day', alternatives: ['A week'] },
        { text: 'Which store?', recommendation: 'Redis' },
      ],
    })}`,
  });
  await done;

  const { questions } = await client.request('questions.list', {
    session: session.id,
    agent: 'ttl',
  });
  expect(questions[0]?.options).toEqual([
    { label: 'A day', answer: 'A day', recommended: true },
    { label: 'A week', answer: 'A week', recommended: false },
    { label: 'Later', answer: LATER, recommended: false },
  ]);
  expect(questions[1]?.options).toEqual([
    { label: 'Redis', answer: 'Redis', recommended: true },
    { label: "I'll answer freely", answer: null, recommended: false },
    { label: 'Later', answer: 'later', recommended: false },
  ]);
});

test('find never lists an archived session', async () => {
  const { client, session } = await boot();
  await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts after a day',
    kind: 'plan',
    mode: 'cold',
    mission: 'Plan the cart expiry',
  });
  const ids = async () =>
    (await client.request('find', { question: 'Expire', workspace: 'shop' })).sessions.map(
      (hit) => hit.session.id,
    );
  expect(await ids()).toEqual([session.id]);
  await client.request('session.close', { session: session.id });
  await client.request('session.archive', { session: session.id });
  expect(await ids()).toEqual([]);
});
