import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { type Carnet, createWorkspace, openCarnetStore, workspaceFilePath } from '@rucher/core';
import type { Client, EventName, EventPayload } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { roomy } from './roomy.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function boot(options: { autonomy?: string; modes?: string[] } = {}) {
  const logs: string[] = [];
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
  if (options.autonomy) {
    const file = workspaceFilePath('shop', env);
    const content = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...content, autonomy: options.autonomy }));
  }
  const harness = fakeHarness();
  if (options.modes) harness.capabilities.permissionModes = options.modes;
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
    log: { path: join(root, 'server.log'), write: (line: string) => void logs.push(line) },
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
  return { client, session, harness, decisions, read, logs };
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

test("an agent's edit in its worktree is asked like any other: no rule allows it", async () => {
  const { client, session, decisions, read } = await boot();
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'expiry',
    task: 'Make carts expire',
    kind: 'implement',
    mode: 'cold',
    mission: 'Make carts expire.',
  });
  const worktree = read((carnet) => carnet.agents.byId(agent.id)?.isolatedSpace);
  const file = join(worktree!, 'src', 'cart.ts');
  const asked = next(client, 'permission.requested');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'expiry' },
    text: use('Write', { file_path: file, content: 'x' }),
  });
  expect(await asked).toMatchObject({ agent: 'expiry', tool: 'Write' });
  const { runners } = await client.request('state.snapshot', {});
  expect(runners.flatMap((runner) => runner.permissions)).toHaveLength(1);
  expect(decisions(agent.id)).toEqual([]);
});

test('a pending permission makes the session waiting in the snapshot and in the list', async () => {
  const { client, session } = await boot();
  await client.request('agent.create', {
    session: session.id,
    name: 'expiry',
    task: 'Make carts expire',
    kind: 'implement',
    mode: 'cold',
    mission: 'Make carts expire.',
  });
  const asked = next(client, 'permission.requested');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'expiry' },
    text: 'ask pnpm add ioredis',
  });
  await asked;
  const { workspaces } = await client.request('state.snapshot', {});
  const viewed = workspaces
    .flatMap((workspace) => workspace.sessions)
    .find((s) => s.id === session.id);
  const { sessions } = await client.request('session.list', { workspace: 'shop' });
  const listed = sessions.find((s) => s.id === session.id);
  expect(viewed?.activity).toBe('waiting');
  expect(listed?.activity).toBe('waiting');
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
  await client.request('state.subscribe', {});
  const resolved = next(client, 'permission.resolved');
  const replied = next(client, 'reply.changed');
  expect(
    await client.request('permission.resolve', {
      id: request.id,
      decision: 'deny',
      reason: 'not this one',
    }),
  ).toEqual({ resolved: true });
  expect((await replied).line).toMatchObject({
    text: 'Deny: not this one → session · runs `ask pnpm add ioredis`',
    sent: 'not this one',
    state: 'done',
  });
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
    text: use('AskUserQuestion', {
      questions: [{ question, header: 'Client', options: [{ label: 'ioredis' }] }],
    }),
  });
  const request = await asked;
  expect(request.tool).toBe('AskUserQuestion');
  expect(request.toolCallId).toBe(`call-${request.id}`);
  expect(request.question).toEqual({
    questions: [
      { text: question, header: 'Client', options: [{ label: 'ioredis' }], multiSelect: false },
    ],
  });
  await client.request('permission.resolve', {
    id: request.id,
    decision: 'allow',
    answers: { 0: 'ioredis' },
  });
  expect(harness.runners[0]!.answers.get(request.id)).toEqual({ 0: 'ioredis' });
  expect(decisions()[0]).toMatchObject({
    actor: 'human',
    answer: { decision: 'allow', answers: { 0: 'ioredis' } },
  });
});

test('a read of the main goes to the clients too', async () => {
  const { client, session, decisions } = await boot();
  const asked = next(client, 'permission.requested');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: use('Grep', { pattern: 'cart' }),
  });
  await asked;
  const { runners } = await client.request('state.snapshot', {});
  expect(runners[0]?.permissions).toHaveLength(1);
  expect(decisions()).toEqual([]);
});

test('the cause and grants reach the clients, the scope reaches the runner, the journal and the event', async () => {
  const { client, session, harness, decisions } = await boot();
  const asked = next(client, 'permission.requested');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: 'ask pnpm add ioredis',
  });
  const request = await asked;
  expect(request).toMatchObject({ cause: 'mode', sessionGrants: ['Bash(pnpm add:*)'] });
  const { runners } = await client.request('state.snapshot', {});
  expect(runners[0]?.permissions[0]).toMatchObject({
    cause: 'mode',
    sessionGrants: ['Bash(pnpm add:*)'],
  });
  const resolved = next(client, 'permission.resolved');
  await client.request('permission.resolve', {
    id: request.id,
    decision: 'allow',
    scope: 'session',
  });
  expect(await resolved).toMatchObject({ decision: 'allow', scope: 'session' });
  expect(harness.runners[0]!.scopes.get(request.id)).toBe('session');
  expect(decisions()[0]).toMatchObject({ answer: { decision: 'allow', scope: 'session' } });
});

test('the mode of the profile reaches the runner, default when the harness lacks it', async () => {
  const start = async (options: Parameters<typeof boot>[0]) => {
    const booted = await boot(options);
    await booted.client.request('chat.send', {
      session: booted.session.id,
      target: { to: 'main' },
      text: 'hi',
    });
    return booted;
  };
  expect((await start({})).harness.runners[0]!.opts.permissionMode).toBe('default');
  expect((await start({ autonomy: 'auto' })).harness.runners[0]!.opts.permissionMode).toBe('auto');
  const lacking = await start({ autonomy: 'auto', modes: ['default'] });
  expect(lacking.harness.runners[0]!.opts.permissionMode).toBe('default');
  expect(lacking.logs.join('\n')).toContain('no auto permission mode');
});
