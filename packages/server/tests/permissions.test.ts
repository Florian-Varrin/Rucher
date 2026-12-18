import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { type Carnet, createWorkspace, openCarnetStore } from '@rucher/core';
import type { Client, EventName, EventPayload } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function boot() {
  const root = mkdtempSync(join(tmpdir(), 'rucher-permissions-'));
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
    history: () => Promise.resolve([]),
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
  const read = <T>(read: (carnet: Carnet) => T): T => {
    const store = openCarnetStore({ env });
    try {
      return read(store.forSession(session.id));
    } finally {
      store.close();
    }
  };
  const decisions = (agent?: number) =>
    read((carnet) => carnet.decisions.list(session.id, { agentId: agent }));
  return { client, session, harness, decisions, read };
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

const use = (tool: string, input: Record<string, unknown>) =>
  `use ${tool} ${JSON.stringify(input)}`;

test("a worktree agent's edit in its worktree is allowed by rule and journaled", async () => {
  const { client, session, decisions, read } = await boot();
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'expiry',
    task: 'Make carts expire',
    kind: 'implement',
    mode: 'cold',
    mission: 'Make carts expire.',
  });
  const worktree = read((carnet) => carnet.agents.byId(agent.id)?.worktree);
  const file = join(worktree!, 'src', 'cart.ts');
  const asked = next(client, 'permission.requested');
  const resolved = next(client, 'permission.resolved');
  const reply = next(client, 'chat.message', (message) => !message.text.startsWith('echo'));
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'expiry' },
    text: use('Write', { file_path: file, content: 'x' }),
  });
  expect(await asked).toMatchObject({ agent: 'expiry', tool: 'Write' });
  expect(await resolved).toMatchObject({
    agent: 'expiry',
    decision: 'allow',
    by: { kind: 'rule', rule: 'own-worktree' },
  });
  expect((await reply).text).toBe('allowed');
  expect(decisions(agent.id)).toEqual([
    expect.objectContaining({
      usage: 'permission',
      level: 1,
      actor: 'rule',
      action: 'allow',
      question: { tool: 'Write', input: { file_path: file, content: 'x' } },
      answer: { decision: 'allow', rule: 'own-worktree' },
      latencyMs: expect.any(Number),
    }),
  ]);
  const { runners } = await client.request('state.snapshot', {});
  expect(runners.flatMap((runner) => runner.permissions)).toEqual([]);
});

test("a Bash call goes to the clients and the human's answer is journaled", async () => {
  const { client, session, decisions } = await boot();
  const asked = next(client, 'permission.requested');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: 'ask pnpm add ioredis',
  });
  const request = await asked;
  expect(decisions()).toEqual([]);
  const resolved = next(client, 'permission.resolved');
  expect(
    await client.request('permission.resolve', {
      id: request.id,
      decision: 'deny',
      reason: 'not this one',
    }),
  ).toEqual({ resolved: true });
  expect(await resolved).toMatchObject({ decision: 'deny', by: { kind: 'client' } });
  expect(decisions()).toEqual([
    expect.objectContaining({
      agentId: null,
      level: 4,
      actor: 'human',
      action: 'deny',
      question: { tool: 'Bash', input: { command: 'ask pnpm add ioredis' } },
      answer: { decision: 'deny', reason: 'not this one' },
    }),
  ]);
});

test("a client's answers reach the main's AskUserQuestion and the journal", async () => {
  const { client, session, harness, decisions } = await boot();
  const question = 'Which Redis client should the cache use?';
  const asked = next(client, 'permission.requested');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: use('AskUserQuestion', { questions: [{ question, header: 'Client', options: [] }] }),
  });
  const request = await asked;
  expect(request.tool).toBe('AskUserQuestion');
  await client.request('permission.resolve', {
    id: request.id,
    decision: 'allow',
    answers: { [question]: 'ioredis' },
  });
  expect(harness.runners[0]!.answers.get(request.id)).toEqual({ [question]: 'ioredis' });
  expect(decisions()[0]).toMatchObject({
    actor: 'human',
    answer: { decision: 'allow', answers: { [question]: 'ioredis' } },
  });
});

test("the main's reads are allowed by rule, its edits go to the clients", async () => {
  const { client, session, decisions } = await boot();
  const resolved = next(client, 'permission.resolved');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: use('Grep', { pattern: 'cart' }),
  });
  expect(await resolved).toMatchObject({ by: { kind: 'rule', rule: 'read-only-tool' } });
  const asked = next(client, 'permission.requested');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: use('Edit', { file_path: join(tmpdir(), 'cart.ts') }),
  });
  await asked;
  const { runners } = await client.request('state.snapshot', {});
  expect(runners[0]?.permissions).toHaveLength(1);
  expect(decisions()).toHaveLength(1);
});
