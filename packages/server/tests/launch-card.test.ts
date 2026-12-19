import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { createWorkspace, openCarnetStore } from '@rucher/core';
import { type MethodName, ProtocolError } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';

const stops: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

// The session the fixtures name.
const SESSION = '0f8c1a2e-5b7d-4c3a-9e21-6d4f8a0b2c11';
const FIXTURES = join(import.meta.dirname, '..', '..', 'protocol', 'fixtures');

async function boot(harness = fakeHarness()) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-launch-card-'));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  createWorkspace('shop', { repos: [repo], env });
  const store = openCarnetStore({ env });
  store.workspace('shop').sessions.create({ id: SESSION, kind: 'active', name: 'card', cwd: repo });
  store.close();
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => harness,
    history: () => Promise.resolve([]),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 60_000,
    idleMinutes: 0,
  });
  stops.push(() => server.stop());
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  stops.unshift(() => Promise.resolve(client.close()));
  return { client, repo };
}

function fixture(method: MethodName): { params: never; result: unknown } {
  const { request, response } = JSON.parse(
    readFileSync(join(FIXTURES, `${method}.json`), 'utf8'),
  ) as { request: { params: never }; response: { result: unknown } };
  return { params: request.params, result: response.result };
}

test('the fixtures of the kinds and workflows reads run against the live handlers', async () => {
  const { client } = await boot();
  for (const method of ['kinds.list', 'workflows.list'] as const) {
    const { params, result } = fixture(method);
    const live = (await client.request(method, params)) as Record<string, unknown[]>;
    const key = method === 'kinds.list' ? 'kinds' : 'workflows';
    const builtIns = (result as Record<string, { layer: string }[]>)[key]!.filter(
      (row) => row.layer === 'built-in',
    );
    expect(live[key]).toEqual(expect.arrayContaining(builtIns));
  }
  const kind = await client.request('kinds.show', fixture('kinds.show').params);
  expect(kind).toMatchObject({ kind: { name: 'plan', layer: 'built-in' }, path: null });
  expect(kind.sources).toEqual((fixture('kinds.show').result as { sources: unknown }).sources);
  const workflow = await client.request('workflows.show', fixture('workflows.show').params);
  // The fixture shortens the notes.
  expect({ ...workflow, workflow: { ...workflow.workflow, notes: '' } }).toEqual(
    fixture('workflows.show').result,
  );
  await expect(client.request('kinds.show', { name: 'nope' })).rejects.toMatchObject({
    data: { code: 'INVALID_KIND' },
  });
});

test('launch.suggest fills the card without the main, and says why a fork is not there', async () => {
  const unforking = fakeHarness();
  unforking.capabilities = { ...unforking.capabilities, fork: false };
  delete unforking.fork;
  const { client } = await boot(unforking);
  const replayed = await client.request('launch.suggest', fixture('launch.suggest').params);
  expect(replayed).toMatchObject({
    kind: 'implement',
    mode: 'cold',
    forkUnavailable: 'the claude-code harness cannot fork',
  });
  // The fixture's agent and document are not in this home.
  expect(replayed.problems).toEqual([
    'No agent redis-plan in this session',
    'No file /home/dev/src/shop-api/docs/cache.md',
  ]);
  expect(replayed.mission).toBe(
    'Add a Redis cache to the product reads.\n\nYou are an implement agent.',
  );
  const plan = await client.request('launch.suggest', { session: 'card', kind: 'plan' });
  expect(plan).toMatchObject({ mode: 'cold', mission: 'You are a plan agent.', repos: [] });

  await Promise.all(stops.splice(0).map((stop) => stop()));
  const { client: other } = await boot(fakeHarness());
  expect(await other.request('launch.suggest', { session: SESSION, kind: 'plan' })).toMatchObject({
    mode: 'cold',
    forkUnavailable: 'the main has no conversation yet',
    mission: 'You are a plan agent.',
  });
});

test('a fresh session stores a launch as cold, and a fork after the main has spoken', async () => {
  const { client } = await boot(fakeHarness());
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'fresh',
    kind: 'active',
  });
  expect(
    await client.request('launch.suggest', { session: session.id, kind: 'plan' }),
  ).toMatchObject({
    mode: 'cold',
    forkUnavailable: 'the main has no conversation yet',
  });
  await expect(
    client.request('agent.create', {
      session: session.id,
      name: 'ttl',
      task: 'Plan the ttl',
      kind: 'plan',
      mode: 'fork',
    }),
  ).rejects.toMatchObject({ data: { code: 'MISSION_REQUIRED' } });
  const created = await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Plan the ttl',
    kind: 'plan',
    mode: 'fork',
    mission: 'Plan the ttl.',
  });
  expect(created.mode).toBe('cold');
  expect(created.agent).toMatchObject({ name: 'ttl', kind: 'plan' });

  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: 'hello',
  });
  expect(
    await client.request('launch.suggest', { session: session.id, kind: 'plan' }),
  ).toMatchObject({
    mode: 'fork',
    forkUnavailable: null,
    mission: null,
  });
});

test('references are added by absolute path, listed and removed', async () => {
  const { client, repo } = await boot();
  const doc = join(repo, 'cache.md');
  writeFileSync(doc, '# Cache design\n');
  const { reference } = await client.request('ref.add', { session: 'card', path: doc });
  expect(reference).toMatchObject({ scope: 'session', path: doc, title: 'Cache design' });
  expect(await client.request('ref.list', { session: SESSION })).toEqual({
    references: [reference],
  });
  const refused = await client
    .request('ref.add', { session: SESSION, path: 'cache.md' })
    .catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(ProtocolError);
  expect((refused as ProtocolError).message).toMatch(/absolute path/);
  const removed = await client.request('ref.remove', { session: SESSION, ref: doc });
  expect(removed.reference.removedAt).not.toBeNull();
  expect(await client.request('ref.list', { session: SESSION })).toEqual({ references: [] });
  await expect(
    client.request('ref.remove', { session: SESSION, ref: String(reference.id) }),
  ).rejects.toMatchObject({ data: { code: 'REFERENCE_NOT_FOUND' } });
});
