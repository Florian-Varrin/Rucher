import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { connectOrSpawn } from '@rucher/protocol/node';
import { type RunningServer, startServer } from '@rucher/server';
import { scriptedHarness, scriptedHistory, type Transcripts } from '../dev/harness.ts';
import { REPOS, seed, seedServerSession, specPath, WORKSPACE } from '../dev/seed.ts';
import { createLauncher } from '../src/launch/store.ts';

const byText = (a: string, b: string) => a.localeCompare(b);

let server: RunningServer | undefined;
const roots: string[] = [];
afterEach(async () => {
  await server?.stop();
  server = undefined;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function home(): { root: string; env: NodeJS.ProcessEnv } {
  const root = mkdtempSync(join(tmpdir(), 'rucher-gui-test-'));
  roots.push(root);
  return { root, env: { RUCHER_HOME: root, HOME: root, CLAUDE_CONFIG_DIR: join(root, 'claude') } };
}

async function closed(client: { onClose(listener: () => void): void; close(): void }) {
  await new Promise<void>((resolve) => {
    client.onClose(() => resolve());
    client.close();
  });
}

test('the seeded dev server serves its agents and a pending permission', async () => {
  const { root, env } = home();
  seed(env, root);
  server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => scriptedHarness(),
    history: () => Promise.resolve([]),
    idleMinutes: 0,
  });
  await seedServerSession(env, server.socketPath, root);
  const client = await connectOrSpawn({ socketPath: server.socketPath, clientInfo: { name: 't' } });
  const snapshot = await client.request('state.snapshot', {});
  await closed(client);
  const agents = snapshot.workspaces[0]!.sessions.flatMap((view) => view.agents);
  expect(snapshot.workspaces[0]!.sessions.map((view) => view.name ?? '').sort(byText)).toEqual([
    'checkout',
    'deps',
  ]);
  expect(
    agents.map((agent) => [agent.name, agent.status]).sort((a, b) => byText(a[0]!, b[0]!)),
  ).toEqual([
    ['cache-lib', 'running'],
    ['idempotency', 'apply'],
    ['ledger', 'blocked'],
    ['retry-policy', 'answer'],
    ['webhooks', 'running'],
  ]);
  expect(snapshot.runners[0]!.permissions.map((permission) => permission.input)).toEqual([
    { command: 'pnpm add ioredis' },
  ]);
});

test('the scripted main streams reasoning, tools and its reply, and keeps a transcript', async () => {
  const { root, env } = home();
  seed(env, root);
  const transcripts: Transcripts = new Map();
  server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => scriptedHarness({ transcripts }),
    history: scriptedHistory(transcripts),
    idleMinutes: 0,
  });
  const client = await connectOrSpawn({ socketPath: server.socketPath, clientInfo: { name: 't' } });
  const events: string[] = [];
  for (const event of ['chat.reasoning', 'chat.tool', 'chat.delta', 'chat.message'] as const) {
    client.on(event, (payload) => {
      const detail = 'status' in payload ? `${payload.name}:${payload.status}` : '';
      events.push(`${event}${detail ? ` ${detail}` : ''}`);
    });
  }
  const done = new Promise<void>((resolve) => client.on('chat.message', () => resolve()));
  const { session } = await client.request('session.create', {
    workspace: WORKSPACE,
    name: 'work',
    kind: 'active',
  });
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: 'work now',
  });
  await done;
  expect(events.filter((event) => event !== 'chat.delta')).toEqual([
    'chat.reasoning',
    'chat.tool Read:started',
    'chat.tool Read:done',
    'chat.tool Grep:started',
    'chat.tool Grep:done',
    'chat.tool Bash:started',
    'chat.tool Bash:failed',
    'chat.tool Edit:started',
    'chat.tool Edit:done',
    'chat.tool Bash:started',
    'chat.tool Bash:done',
    'chat.message',
  ]);
  expect(events.filter((event) => event === 'chat.delta').length).toBeGreaterThan(1);
  const { messages } = await client.request('chat.history', { session: session.id });
  expect(messages.map((message) => message.role)).toEqual(['user', 'assistant']);
  await closed(client);
});

test('an agent launched from a client runs its own thread, and its launch reaches the main folded in its next message', async () => {
  const { root, env } = home();
  seed(env, root);
  const transcripts: Transcripts = new Map();
  server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => scriptedHarness({ transcripts }),
    history: scriptedHistory(transcripts),
    idleMinutes: 0,
  });
  const client = await connectOrSpawn({ socketPath: server.socketPath, clientInfo: { name: 't' } });
  const contexts: string[][] = [];
  client.on('main.context', (event) => contexts.push(event.lines));
  const replies: string[] = [];
  const waiters: (() => void)[] = [];
  client.on('chat.message', (event) => {
    if (event.agent !== 'cache-lib') return;
    replies.push(event.text);
    waiters.shift()?.();
  });
  const replied = () => new Promise<void>((resolve) => waiters.push(resolve));
  const briefed = replied();
  await seedServerSession(env, server.socketPath, root);
  await briefed;
  const { sessions } = await client.request('session.list', {});
  const session = sessions.find((item) => item.name === 'deps')!.id;

  const [launch] = contexts;
  expect(launch).toHaveLength(1);
  expect(launch![0]).toContain('cache-lib');
  const main = (await client.request('chat.history', { session })).messages;
  expect(main[0]!.text).toMatch(/^<rucher-context>\n.*cache-lib[\s\S]*<\/rucher-context>\n\nask /);

  const answered = replied();
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'cache-lib' },
    text: 'which one?',
  });
  await answered;
  expect(replies[1]).toBe('echo: which one?');
  const thread = (await client.request('chat.history', { session, agent: 'cache-lib' })).messages;
  expect(thread.map((message) => message.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  await closed(client);
});

test('the launch card starts a cold worktree agent on the seeded server', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rucher-gui-test-'));
  const env = { RUCHER_HOME: root, HOME: root, CLAUDE_CONFIG_DIR: join(root, 'claude') };
  seed(env, root);
  server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => scriptedHarness(),
    history: () => Promise.resolve([]),
    idleMinutes: 0,
  });
  await seedServerSession(env, server.socketPath, root);
  const client = await connectOrSpawn({ socketPath: server.socketPath, clientInfo: { name: 't' } });
  const { sessions } = await client.request('session.list', {});
  const session = sessions.find((item) => item.mode === 'server')!.id;
  const { references } = await client.request('ref.list', { session });
  expect(references.map((reference) => [reference.path, reference.title])).toEqual([
    [specPath(root), 'Cache design'],
  ]);

  const launcher = createLauncher();
  launcher.attach(client);
  await launcher.open(session, WORKSPACE, { task: 'Add a Redis cache', pick: 'implement' });
  const { state } = launcher;
  expect(state.suggestion).toMatchObject({ mode: 'cold', worktree: true, repos: REPOS });
  expect(state.suggestion!.forkUnavailable).toMatch(/cannot fork/);
  expect(launcher.problem()).toBe('Pick a repo');
  state.form.repo = 'shop-web';
  const result = await launcher.launch();
  expect(state.error).toBeNull();
  expect(result).toMatchObject({ mode: 'cold', agent: { name: 'add-a-redis', kind: 'implement' } });
  const { agents } = await client.request('agent.list', { session });
  expect(agents.map((agent) => agent.name)).toEqual(['cache-lib', 'add-a-redis']);
  await new Promise<void>((resolve) => {
    client.onClose(() => resolve());
    client.close();
  });
});
