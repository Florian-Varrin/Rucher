import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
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

// `again`: the root of a server already stopped, so its Carnet is reopened as it was left.
async function boot(harness = fakeHarness(), again?: string) {
  const root = again ?? mkdtempSync(join(tmpdir(), 'rucher-launch-card-'));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'repos', 'shop-api');
  if (!again) {
    mkdirSync(repo, { recursive: true });
    createWorkspace('shop', { repos: [repo], env });
    const store = openCarnetStore({ env });
    store
      .workspace('shop')
      .sessions.create({ id: SESSION, kind: 'active', name: 'card', cwd: repo });
    store.close();
  }
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => harness,
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 60_000,
    idleMinutes: 0,
  });
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= server.stop());
  stops.push(stop);
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  stops.unshift(() => Promise.resolve(client.close()));
  return { client, repo, root, stop };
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
  expect(replayed.mission).toBe('Add a Redis cache to the product reads.');
  expect(replayed.name).toBe('add-redis-cache');
  expect(replayed.models).toEqual([{ id: 'fake', default: true }]);
  const plan = await client.request('launch.suggest', { session: 'card', kind: 'plan' });
  expect(plan).toMatchObject({ mode: 'cold', mission: '', repos: [] });

  await Promise.all(stops.splice(0).map((stop) => stop()));
  const { client: other } = await boot(fakeHarness());
  expect(await other.request('launch.suggest', { session: SESSION, kind: 'plan' })).toMatchObject({
    mode: 'cold',
    forkUnavailable: 'the main has no conversation yet',
    mission: '',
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

type TestClient = Awaited<ReturnType<typeof boot>>['client'];

async function serverSession(client: TestClient): Promise<string> {
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cards',
    kind: 'active',
  });
  return session.id;
}

async function cardsOf(client: TestClient, session: string) {
  const snapshot = await client.request('state.snapshot', {});
  return snapshot.workspaces
    .flatMap((workspace) => workspace.sessions)
    .find((view) => view.id === session);
}

test('a launch request reaches the main, which readies a card the human launches', async () => {
  const harness = fakeHarness();
  const { client } = await boot(harness);
  const SESSION = await serverSession(client);
  const { card } = await client.request('launch.request', {
    session: SESSION,
    instruction: 'Find where carts expire',
    kind: 'research',
  });
  expect(card).toBe(1);
  const main = harness.runners[0]!;
  expect(main.sent[0]!.text).toContain('Launch request 1.');
  expect(main.sent[0]!.text).toContain('Kind: research, chosen by the human, keep it.');
  let view = await cardsOf(client, SESSION);
  expect(view?.cards).toMatchObject([{ id: 1, status: 'requested', card: null }]);

  await client.request('chat.send', {
    session: SESSION,
    target: { to: 'main' },
    text: `call launch_prepare ${JSON.stringify({ card, name: 'expiry', task: 'Find where carts expire', kind: 'research', mode: 'cold', mission: 'Find where carts expire.' })}`,
  });
  await vi.waitFor(async () => {
    view = await cardsOf(client, SESSION);
    expect(view?.cards[0]?.status).toBe('ready');
  });
  expect(view?.activity).toBe('waiting');
  expect(view?.agents).toEqual([]);

  const created = await client.request('agent.create', {
    session: SESSION,
    name: 'expiry',
    task: 'Find where carts expire',
    kind: 'research',
    mode: 'cold',
    mission: 'Find where carts expire.',
    card,
  });
  expect(created.agent.name).toBe('expiry');
  expect((await cardsOf(client, SESSION))?.cards ?? []).toEqual([]);
  await expect(
    client.request('agent.create', {
      session: SESSION,
      name: 'again',
      task: 't',
      kind: 'research',
      mode: 'cold',
      mission: 'm',
      card,
    }),
  ).rejects.toMatchObject({ data: { code: 'LAUNCH_CARD_NOT_READY' } });
});

test('agent.create with a card takes the stored cold mode when the client omits it', async () => {
  const harness = fakeHarness();
  const { client } = await boot(harness);
  const SESSION = await serverSession(client);
  const { card } = await client.request('launch.request', {
    session: SESSION,
    instruction: 'Find where carts expire',
    kind: 'research',
  });
  await client.request('chat.send', {
    session: SESSION,
    target: { to: 'main' },
    text: `call launch_prepare ${JSON.stringify({ card, name: 'expiry', task: 'Find where carts expire', kind: 'research', mode: 'cold', mission: 'Find where carts expire.' })}`,
  });
  await vi.waitFor(async () => {
    expect((await cardsOf(client, SESSION))?.cards[0]?.status).toBe('ready');
  });
  const created = await client.request('agent.create', { session: SESSION, card });
  expect(created).toMatchObject({ mode: 'cold', agent: { name: 'expiry', kind: 'research' } });
});

test('a launch request queues behind a main at work, and a dismissed card goes', async () => {
  const harness = fakeHarness();
  const { client } = await boot(harness);
  const SESSION = await serverSession(client);
  await client.request('chat.send', {
    session: SESSION,
    target: { to: 'main' },
    text: 'ask something',
  });
  const { card } = await client.request('launch.request', {
    session: SESSION,
    instruction: 'Plan the cache',
  });
  expect(harness.runners[0]!.sent.map((input) => input.text.slice(0, 15))).toEqual([
    'ask something',
    'Launch request ',
  ]);
  const prepared = await client.request('launch.prepare', {
    session: SESSION,
    card,
    name: 'cache',
    task: 'Plan the cache',
    kind: 'plan',
    mode: 'cold',
    mission: 'Plan the cache.',
  });
  expect(prepared.card).toMatchObject({ id: card, status: 'ready' });
  await expect(
    client.request('launch.prepare', {
      session: SESSION,
      card,
      name: 'cache',
      task: 't',
      kind: 'plan',
      mode: 'cold',
    }),
  ).rejects.toMatchObject({ data: { code: 'INVALID_INPUT' } });
  await client.request('launch.dismiss', { session: SESSION, card });
  expect((await cardsOf(client, SESSION))?.cards ?? []).toEqual([]);
  await expect(client.request('launch.dismiss', { session: SESSION, card })).rejects.toMatchObject({
    data: { code: 'LAUNCH_CARD_NOT_READY' },
  });
});

test('a request shows in the main thread live, as an event line', async () => {
  const { client } = await boot();
  const SESSION = await serverSession(client);
  await client.request('state.subscribe', {});
  const lines: string[] = [];
  client.on('chat.message', (event) => {
    if (event.kind === 'event') lines.push(event.text);
  });
  await client.request('launch.request', {
    session: SESSION,
    instruction: `Find where carts expire ${'and so on '.repeat(20)}\nsecond line`,
  });
  await vi.waitFor(() => expect(lines).toHaveLength(1));
  expect(lines[0]).toHaveLength(120);
  expect(lines[0]).toMatch(/^Launch request 1: Find where carts expire and so on.*…$/);
});

test('closing a session drops its open cards, and a restart keeps a ready one', async () => {
  const first = await boot();
  const SESSION = await serverSession(first.client);
  const prepare = (card: number) =>
    first.client.request('launch.prepare', {
      session: SESSION,
      card,
      name: `cache-${card}`,
      task: 'Plan the cache',
      kind: 'plan',
      mode: 'cold',
      mission: 'Plan the cache.',
    });
  const kept = (
    await first.client.request('launch.request', { session: SESSION, instruction: 'a' })
  ).card;
  await prepare(kept);
  const requested = (
    await first.client.request('launch.request', { session: SESSION, instruction: 'b' })
  ).card;

  first.client.close();
  await first.stop();
  const second = await boot(fakeHarness(), first.root);
  expect((await cardsOf(second.client, SESSION))?.cards).toMatchObject([
    { id: kept, status: 'ready' },
    { id: requested, status: 'requested' },
  ]);

  await second.client.request('session.close', { session: SESSION });
  expect((await cardsOf(second.client, SESSION))?.cards ?? []).toEqual([]);
});
