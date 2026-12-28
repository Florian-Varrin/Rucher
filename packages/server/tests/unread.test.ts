import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createWorkspace, openCarnetStore } from '@rucher/core';
import type { Client } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';

const child = fileURLToPath(new URL('./unread-crash-child.ts', import.meta.url));
const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function home() {
  const root = mkdtempSync(join(tmpdir(), 'rucher-unread-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, RUCHER_HOME: root, HOME: root, CLAUDE_CONFIG_DIR: join(root, 'c') };
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  createWorkspace('shop', { repos: [repo], env });
  const store = openCarnetStore({ env });
  cleanups.unshift(() => store.close());
  return { root, env, carnet: store.workspace('shop'), store };
}

async function serve(
  { root, env }: ReturnType<typeof home>,
  ...args: string[]
): Promise<{ server: ChildProcess; client: Client }> {
  const server = spawn(
    process.execPath,
    ['--experimental-transform-types', '--conditions=development', child, ...args],
    { env, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  cleanups.unshift(() => server.kill('SIGKILL'));
  await once(server.stdout!, 'data');
  const client = await connectOrSpawn({
    socketPath: join(root, 'run', 'server.sock'),
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  return { server, client };
}

const lines = ({ root }: ReturnType<typeof home>) => {
  const path = join(root, 'transcript.jsonl');
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [];
};

const received = (at: ReturnType<typeof home>, text: string) =>
  lines(at).filter((line) => line.includes(text)).length;

const opensItsThread = (at: ReturnType<typeof home>, text: string) =>
  expect(lines(at).find((line) => line.includes(text))).toContain('Discuss only');

const kept = ({ store }: ReturnType<typeof home>) => store.workspace(null).agents.keptMessages();

const died = async (server: ChildProcess) => {
  if (server.signalCode === null) await once(server, 'exit');
  expect(server.signalCode).toBe('SIGKILL');
};

async function agentAtRest(client: Client, at: ReturnType<typeof home>, mission: string) {
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'app',
    kind: 'active',
  });
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'plan',
    mode: 'cold',
    mission,
  });
  await vi.waitFor(() => expect(received(at, mission)).toBe(1), { timeout: 10_000 });
  return { session: session.id, agent };
}

// As a hand-in whose turn is over.
function handIn(
  { store }: ReturnType<typeof home>,
  session: string,
  agent: number,
  questions?: { text: string; recommendation: string }[],
) {
  const { agents } = store.forSession(session);
  if (questions) agents.finishWith(session, 'look', { reportPath: '/r.md', questions });
  else agents.finish(session, 'look', { reportPath: '/r.md', hasQuestions: false });
  agents.turnEnded(agent);
}

// Delivered once, after a restart that sends it or finds it read.
async function arrivesOnce(at: ReturnType<typeof home>, text: string) {
  await serve(at);
  await vi.waitFor(() => expect(kept(at)).toEqual([]), { timeout: 10_000 });
  expect(received(at, text)).toBe(1);
}

const points = [
  ['before the send', 'send'],
  ['between the send and the read', 'held'],
  ['after the read', 'read'],
] as const;

test.each(points)('a message survives a server killed %s', async (_, point) => {
  const at = home();
  const { server, client } = await serve(at, point, 'and-the-tests');
  const { session } = await agentAtRest(client, at, 'Look.');
  await client
    .request('chat.send', {
      session,
      target: { to: 'agent', name: 'look' },
      text: 'and-the-tests',
    })
    .catch(() => undefined);
  await died(server);
  expect(kept(at)).toHaveLength(1);
  expect(received(at, 'and-the-tests')).toBe(point === 'read' ? 1 : 0);
  await arrivesOnce(at, 'and-the-tests');
});

test.each(points)('a Modify of a handed-in agent survives a kill %s', async (_, point) => {
  const at = home();
  const { server, client } = await serve(at, point, 'REWORK');
  const { session, agent } = await agentAtRest(client, at, 'Look.');
  handIn(at, session, agent.id);
  await client
    .request('agent.modify', { session, agent: 'look', text: 'REWORK' })
    .catch(() => undefined);
  await died(server);
  expect(kept(at)).toHaveLength(1);
  await arrivesOnce(at, 'REWORK');
});

test.each(points)('a thread message survives a kill %s', async (_, point) => {
  const at = home();
  const { server, client } = await serve(at, point, 'WHY-THAT');
  const { session, agent } = await agentAtRest(client, at, 'Look.');
  handIn(at, session, agent.id, [{ text: 'Which?', recommendation: 'a' }]);
  const { thread } = await client.request('discussion.open', {
    session,
    agent: 'look',
    item: 'question',
    n: 1,
  });
  await client
    .request('chat.send', { session, target: { to: 'thread', id: thread.id }, text: 'WHY-THAT' })
    .catch(() => undefined);
  await died(server);
  expect(kept(at)).toHaveLength(1);
  await arrivesOnce(at, 'WHY-THAT');
  opensItsThread(at, 'WHY-THAT');
});

test('a server killed in the middle of a detach leaves the session to the terminal', async () => {
  const at = home();
  const { server, client } = await serve(at, 'close', 'and-the-tests');
  const { session } = await agentAtRest(client, at, 'Look.');
  const { agents, sessions } = at.store.forSession(session);
  const agent = agents.require(session, 'look');
  agents.keepMessage(agent.id, 'm1', { input: { id: 'm1', text: 'and-the-tests' } });

  await client.request('session.detach', { session, confirmed: true }).catch(() => undefined);
  await died(server);
  expect(sessions.detachAsked(session)).toBe(true);

  const again = await serve(at);
  expect(sessions.require(session)).toMatchObject({
    attachedTo: null,
    interface: 'claude-code',
    mode: 'interactive',
  });
  expect(sessions.detachAsked(session)).toBe(false);
  expect(kept(at)).toHaveLength(1);
  expect(received(at, 'and-the-tests')).toBe(0);

  await again.client.request('session.resume', { session, takeOver: true });
  await vi.waitFor(() => expect(kept(at)).toEqual([]), { timeout: 10_000 });
  expect(received(at, 'and-the-tests')).toBe(1);
});

test('a thread message survives a server that stops, with its opening', async () => {
  const at = home();
  const { server, client } = await serve(at, 'stop', 'WHY-THAT');
  const { session, agent } = await agentAtRest(client, at, 'Look.');
  handIn(at, session, agent.id, [{ text: 'Which?', recommendation: 'a' }]);
  const { thread } = await client.request('discussion.open', {
    session,
    agent: 'look',
    item: 'question',
    n: 1,
  });
  await client.request('chat.send', {
    session,
    target: { to: 'thread', id: thread.id },
    text: 'WHY-THAT',
  });
  const exited = once(server, 'exit');
  server.kill('SIGTERM');
  await exited;
  await arrivesOnce(at, 'WHY-THAT');
  opensItsThread(at, 'WHY-THAT');
});

test('a wake held behind a thread message follows its turn', async () => {
  const at = home();
  const first = await serve(at);
  const { session, agent } = await agentAtRest(first.client, at, 'Look.');
  handIn(at, session, agent.id, [{ text: 'Which?', recommendation: 'a' }]);
  const { thread } = await first.client.request('discussion.open', {
    session,
    agent: 'look',
    item: 'question',
    n: 1,
  });
  first.server.kill('SIGKILL');
  await died(first.server);
  const { agents } = at.store.forSession(session);
  agents.keepMessage(agent.id, 'wake-1', {
    input: { id: 'wake-1', text: 'FINDINGS-BACK' },
    silent: true,
    held: true,
  });
  agents.keepMessage(agent.id, 'said-1', {
    input: { id: 'said-1', text: 'SLOW-WHY' },
    thread: thread.id,
  });
  await serve(at, 'slow', 'SLOW-WHY');
  await vi.waitFor(() => expect(kept(at)).toEqual([]), { timeout: 10_000 });
  const said = lines(at);
  const where = (text: string) => said.findIndex((line) => line.includes(text));
  expect(received(at, 'FINDINGS-BACK')).toBe(1);
  expect(where('SLOW-WHY')).toBeLessThan(where('FINDINGS-BACK'));
  expect(agents.require(session, 'look').note ?? '').not.toContain('did not resume');
});

test('a message whose resume fails after a restart is kept for the next one', async () => {
  const at = home();
  const first = await serve(at, 'held', 'LATER');
  const { session } = await agentAtRest(first.client, at, 'Look.');
  await first.client
    .request('chat.send', { session, target: { to: 'agent', name: 'look' }, text: 'LATER' })
    .catch(() => undefined);
  await died(first.server);
  const second = await serve(at, 'broken');
  await vi.waitFor(
    () =>
      expect(at.store.forSession(session).agents.require(session, 'look').note).toContain(
        'not today',
      ),
    { timeout: 10_000 },
  );
  expect(kept(at)).toHaveLength(1);
  second.server.kill('SIGKILL');
  await died(second.server);
  await arrivesOnce(at, 'LATER');
});

test('a message survives a server that stops', async () => {
  const at = home();
  const { server, client } = await serve(at, 'stop', 'and-the-tests');
  const { session } = await agentAtRest(client, at, 'Look.');
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'look' },
    text: 'and-the-tests',
  });
  const exited = once(server, 'exit');
  server.kill('SIGTERM');
  await exited;
  expect(kept(at)).toHaveLength(1);
  await arrivesOnce(at, 'and-the-tests');
});

test('a wake held for a thread is sent after a restart', async () => {
  const at = home();
  const first = await serve(at);
  const { session, agent } = await agentAtRest(first.client, at, 'Look.');
  first.server.kill('SIGKILL');
  await died(first.server);
  at.store.forSession(session).agents.keepMessage(agent.id, 'wake-1', {
    input: { id: 'wake-1', text: 'FINDINGS-BACK' },
    silent: true,
    held: true,
  });
  await arrivesOnce(at, 'FINDINGS-BACK');
});

test('a closed agent is sent nothing after a restart', async () => {
  const at = home();
  const { server, client } = await serve(at, 'held', 'LATE');
  const { session, agent } = await agentAtRest(client, at, 'Look.');
  await client
    .request('chat.send', { session, target: { to: 'agent', name: 'look' }, text: 'LATE' })
    .catch(() => undefined);
  await died(server);
  at.store.forSession(session).agents.moveStatus(agent.id, 'closed', null);
  await serve(at);
  await vi.waitFor(() => expect(kept(at)).toEqual([]), { timeout: 10_000 });
  expect(received(at, 'LATE')).toBe(0);
});
