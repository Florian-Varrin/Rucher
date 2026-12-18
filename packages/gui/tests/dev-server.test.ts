import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { connectOrSpawn } from '@rucher/protocol/node';
import { type RunningServer, startServer } from '@rucher/server';
import { scriptedHarness, scriptedHistory, type Transcripts } from '../dev/harness.ts';
import { seed, seedServerSession, WORKSPACE } from '../dev/seed.ts';

const byText = (a: string, b: string) => a.localeCompare(b);

let server: RunningServer | undefined;
let root: string | undefined;
afterEach(async () => {
  await server?.stop();
  if (root) rmSync(root, { recursive: true, force: true });
});

test('the seeded dev server serves its agents and a pending permission', async () => {
  root = mkdtempSync(join(tmpdir(), 'rucher-gui-test-'));
  const env = { RUCHER_HOME: root, HOME: root, CLAUDE_CONFIG_DIR: join(root, 'claude') };
  seed(env, root);
  server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => scriptedHarness(),
    history: () => Promise.resolve([]),
    idleMinutes: 0,
  });
  await seedServerSession(env, server.socketPath);
  const client = await connectOrSpawn({ socketPath: server.socketPath, clientInfo: { name: 't' } });
  const snapshot = await client.request('state.snapshot', {});
  await new Promise<void>((resolve) => {
    client.onClose(() => resolve());
    client.close();
  });
  const agents = snapshot.workspaces[0]!.sessions.flatMap((view) => view.agents);
  expect(snapshot.workspaces[0]!.sessions.map((view) => view.name ?? '').sort(byText)).toEqual([
    'checkout',
    'deps',
  ]);
  expect(
    agents.map((agent) => [agent.name, agent.status]).sort((a, b) => byText(a[0]!, b[0]!)),
  ).toEqual([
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
  root = mkdtempSync(join(tmpdir(), 'rucher-gui-test-'));
  const env = { RUCHER_HOME: root, HOME: root, CLAUDE_CONFIG_DIR: join(root, 'claude') };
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
  await new Promise<void>((resolve) => {
    client.onClose(() => resolve());
    client.close();
  });
});
