import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  createClient,
  ERROR_CODES,
  handshake,
  memoryTransportPair,
  type MethodResult,
  type Transport,
} from '@rucher/protocol';
import agentListFixture from '@rucher/protocol/fixtures/agent.list.json' with { type: 'json' };
import snapshotFixture from '@rucher/protocol/fixtures/state.snapshot.json' with { type: 'json' };
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { type Center, createCenter } from '../src/center/center.ts';
import { createChat } from '../src/chat/store.ts';
import { createLauncher } from '../src/launch/store.ts';
import PermissionCard from '../src/pupitre/PermissionCard.vue';
import PupitreView from '../src/pupitre/Pupitre.vue';
import {
  createReorder,
  launchAgent,
  reorderedQueue,
  revealTarget,
} from '../src/pupitre/actions.ts';
import { sessionIcons, strayPermissions } from '../src/pupitre/status.ts';
import { createPupitre, HEARTBEAT_MS } from '../src/pupitre/store.ts';

function mockPlatform(): Platform {
  return {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
    editText: () => Promise.resolve(null),
    pickFile: () => Promise.resolve(null),
  };
}

test('the pupitre loads the fixtures state and answers a permission', async () => {
  const pupitre = createPupitre(mockPlatform());
  await pupitre.start();
  expect(pupitre.state.connection).toBe('open');
  expect(pupitre.state.error).toBeNull();
  const runner = pupitre.state.snapshot!.runners[0]!;
  expect(runner.permissions.map((permission) => permission.id)).toEqual(['perm-3', 'perm-ask']);

  await pupitre.resolvePermission('perm-3', 'allow');
  await pupitre.resolvePermission('perm-ask', 'allow', { 'Which cache store?': 'Redis' });
  expect(pupitre.state.snapshot!.runners[0]!.permissions).toEqual([]);
});

test('a permission card offers allow for the session with its grants', async () => {
  const pupitre = createPupitre(mockPlatform());
  await pupitre.start();
  const [card] = pupitre.state.snapshot!.runners[0]!.permissions;
  const html = await renderToString(
    createSSRApp(PermissionCard, { pupitre, permission: card!, who: 'impl' }),
  );
  expect(html).toContain('Allow once');
  expect(html).toContain('data-testid="permission-allow-session"');
  expect(html).toContain('Bash(pnpm add:*)');
  expect(html).toContain('Asked by the permission mode');
  const bare = { id: 'p', tool: 'Bash', input: { command: 'ls' } };
  const without = await renderToString(
    createSSRApp(PermissionCard, { pupitre, permission: bare, who: 'impl' }),
  );
  expect(without).not.toContain('permission-allow-session');
  await pupitre.resolvePermission(card!.id, 'allow', undefined, 'session');
  expect(pupitre.state.snapshot!.runners[0]!.permissions.map((item) => item.id)).not.toContain(
    card!.id,
  );
});

test('the mock refuses what its fixtures do not play', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  await expect(rpc.request('server.stop', {})).rejects.toMatchObject({
    code: ERROR_CODES.NOT_SUPPORTED,
  });
});

test('a new session is created active in its workspace, listed and selected', async () => {
  const pupitre = createPupitre(mockPlatform());
  await pupitre.start();
  const session = await pupitre.createSession('shop', 'ttl');
  expect(session).toMatchObject({ name: 'ttl', workspace: 'shop', kind: 'active' });
  expect(pupitre.state.sessions.map((item) => item.name)).toEqual(['cache', 'docs', 'ttl']);
  expect(pupitre.state.selected).toEqual({ session: session.id, agent: null });

  const unnamed = await pupitre.createSession('shop');
  expect(unnamed.name).toBeNull();
  await expect(pupitre.createSession('shop', 'ttl')).rejects.toThrow(
    'A session named "ttl" already exists',
  );
  expect(pupitre.state.selected).toEqual({ session: unnamed.id, agent: null });
});

test('the pupitre shows the harness warning from server.status', async () => {
  const platform = mockPlatform();
  const pupitre = createPupitre({
    ...platform,
    async connect() {
      const transport = await platform.connect();
      return {
        ...transport,
        onLine: (listener) =>
          transport.onLine((line) =>
            listener(line.replace('"warning":null', '"warning":"Claude Code is too old"')),
          ),
      };
    },
  });
  await pupitre.start();
  expect(pupitre.state.warning).toBe('Claude Code is too old');
});

interface Connection {
  server: Transport;
  sent: { method: string; params: Record<string, unknown> }[];
}

// Every connection reaches the same mock state, as a restarted server reads the same Carnet.
function recordingPlatform(options: { failures?: number } = {}) {
  const state = structuredClone(snapshotFixture.response.result) as MethodResult<'state.snapshot'>;
  const connections: Connection[] = [];
  const drop = { changes: false };
  let failures = options.failures ?? 0;
  const platform: Platform = {
    id: 'web',
    connect() {
      if (failures > 0) {
        failures--;
        return Promise.reject(new Error('No Rucher server'));
      }
      const [client, server] = memoryTransportPair();
      serveMock(server, state);
      const connection: Connection = { server, sent: [] };
      connections.push(connection);
      return Promise.resolve({
        ...client,
        send(line) {
          const { method, params } = JSON.parse(line) as Connection['sent'][number];
          connection.sent.push({ method, params });
          return client.send(line);
        },
        onLine(listener) {
          client.onLine((line) => {
            if (!(drop.changes && line.includes('"method":"changes"'))) listener(line);
          });
        },
      });
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
    editText: () => Promise.resolve(null),
    pickFile: () => Promise.resolve(null),
  };
  return { platform, connections, drop };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 20; index++) await Promise.resolve();
}

function useTimers(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
}

afterEach(() => {
  vi.useRealTimers();
});

test('a lost connection is opened again, subscribed from the last seq and read again', async () => {
  useTimers();
  const { platform, connections } = recordingPlatform();
  const pupitre = createPupitre(platform);
  await pupitre.start();
  expect(pupitre.state.connection).toBe('open');
  pupitre.state.activities['cache/stale'] = 'working';
  const seq = pupitre.state.snapshot!.seq;

  connections[0]!.server.close();
  await flush();
  expect(pupitre.state.connection).toBe('reconnecting');
  expect(connections).toHaveLength(1);

  await vi.advanceTimersByTimeAsync(500);
  await flush();
  expect(connections).toHaveLength(2);
  expect(pupitre.state.connection).toBe('open');
  expect(pupitre.state.activities).toEqual({});
  const methods = connections[1]!.sent.map((request) => request.method);
  expect(methods.slice(0, 4)).toEqual([
    'initialize',
    'state.subscribe',
    'state.snapshot',
    'session.list',
  ]);
  expect(connections[1]!.sent[1]!.params).toEqual({ since: seq });
  pupitre.stop();
});

test('connecting retries with a growing delay, then clears the error once open', async () => {
  useTimers();
  const { platform, connections } = recordingPlatform({ failures: 2 });
  const pupitre = createPupitre(platform);
  await pupitre.start();
  expect(pupitre.state.connection).toBe('connecting');
  expect(pupitre.state.error).toBe('No Rucher server');

  await vi.advanceTimersByTimeAsync(500);
  expect(pupitre.state.connection).toBe('connecting');
  await vi.advanceTimersByTimeAsync(999);
  expect(connections).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  await flush();
  expect(connections).toHaveLength(1);
  expect(pupitre.state.connection).toBe('open');
  expect(pupitre.state.error).toBeNull();
  pupitre.stop();
});

test('a stopped pupitre stays closed', async () => {
  useTimers();
  const { platform, connections } = recordingPlatform();
  const pupitre = createPupitre(platform);
  await pupitre.start();
  pupitre.stop();
  await flush();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(connections).toHaveLength(1);
  expect(pupitre.state.connection).toBe('closed');
});

test('the heartbeat reads the state again only when the feed moved without it', async () => {
  useTimers();
  const { platform, connections, drop } = recordingPlatform();
  const pupitre = createPupitre(platform);
  await pupitre.start();
  const snapshots = () =>
    connections[0]!.sent.filter((request) => request.method === 'state.snapshot').length;
  const before = snapshots();

  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  await flush();
  expect(connections[0]!.sent.at(-1)).toEqual({ method: 'state.subscribe', params: {} });
  expect(snapshots()).toBe(before);

  drop.changes = true;
  const seq = pupitre.state.snapshot!.seq;
  await pupitre.request('session.resume', { session: pupitre.state.sessions[0]!.id });
  await flush();
  expect(pupitre.state.snapshot!.seq).toBe(seq);

  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  await flush();
  expect(snapshots()).toBe(before + 1);
  expect(pupitre.state.snapshot!.seq).toBe(seq + 1);
  pupitre.stop();
});

test('a new wait notifies for a server session only, not a terminal one', async () => {
  const state = structuredClone(snapshotFixture.response.result) as MethodResult<'state.snapshot'>;
  const server = state.workspaces[0]!.sessions[0]!;
  const terminal = { ...structuredClone(server), id: 'terminal', interface: 'claude-code' };
  state.workspaces[0]!.sessions.push(terminal);
  const notified: string[] = [];
  const pupitre = createPupitre({
    ...mockPlatform(),
    connect() {
      const [client, transport] = memoryTransportPair();
      serveMock(transport, state);
      return Promise.resolve(client);
    },
    notify: (_title, body) => notified.push(body),
  });
  await pupitre.start();

  const agent = agentListFixture.response.result.agents[0]!;
  server.waiting.push({ ...agent, name: 'on-server' } as never);
  terminal.waiting.push({ ...agent, name: 'in-terminal' } as never);
  await pupitre.resolvePermission('perm-3', 'allow');
  pupitre.stop();
  expect(notified).toEqual(['on-server']);
});

async function renderPupitre(
  props: { workspace?: string | null; opened?: string[]; center?: Center } = {},
) {
  const pupitre = createPupitre(mockPlatform());
  await pupitre.start();
  const html = await renderToString(
    createSSRApp(PupitreView, {
      pupitre,
      chat: createChat(),
      launcher: createLauncher(),
      ...props,
    }),
  );
  pupitre.stop();
  return { html, pupitre };
}

test('the center holds one view and goes back to the chat', () => {
  const center = createCenter();
  expect(center.state.view).toEqual({ type: 'chat' });
  center.open({ type: 'questions', session: 's1', agent: 'plan' });
  expect(center.state.view).toEqual({ type: 'questions', session: 's1', agent: 'plan' });
  center.open({ type: 'report', session: 's1', agent: null });
  expect(center.state.view).toEqual({ type: 'report', session: 's1', agent: null });
  center.close();
  expect(center.state.view).toEqual({ type: 'chat' });
});

test('session icons: the turn mark then each distinct waiting status', () => {
  expect(sessionIcons(null)).toBe('');
  expect(sessionIcons({ turn: null, waiting: [] })).toBe('');
  const waiting = [{ status: 'review' }, { status: 'answer' }, { status: 'review' }] as never;
  expect(sessionIcons({ turn: 'working', waiting })).toBe('⚙️ 👀 ❓');
});

test('a permission of a running agent shows once, under its Running row', async () => {
  const pupitre = createPupitre(mockPlatform());
  await pupitre.start();
  const runner = pupitre.state.snapshot!.runners[0]!;
  const sessionView = pupitre.state.snapshot!.workspaces[0]!.sessions[0]!;
  const running = sessionView.agents.find((agent) => agent.status === 'running')!;
  expect(sessionView.waiting.map((agent) => agent.name)).not.toContain(running.name);
  runner.permissions = [];
  const held = { id: 'perm-run', tool: 'Bash', input: { command: 'ls' } };
  pupitre.state.snapshot!.runners.push({
    ...runner,
    agent: running.name,
    permissions: [held],
  } as never);
  const html = await renderToString(
    createSSRApp(PupitreView, { pupitre, chat: createChat(), launcher: createLauncher() }),
  );
  pupitre.stop();
  expect(html.split('data-testid="permission-perm-run"')).toHaveLength(2);
  const runningList = html.slice(html.indexOf('data-testid="running"'));
  expect(runningList).toContain('data-testid="permission-perm-run"');
});

test('an agent held by a review shows under Waiting on agents with the review', async () => {
  const pupitre = createPupitre(mockPlatform());
  await pupitre.start();
  const sessionView = pupitre.state.snapshot!.workspaces[0]!.sessions[0]!;
  const [held] = sessionView.waiting;
  sessionView.waiting = sessionView.waiting.slice(1);
  sessionView.blocked = [
    { ...held!, blocked: true, blockedOn: 'held-review', awaiting: 'held-review' } as never,
  ];
  const html = await renderToString(
    createSSRApp(PupitreView, { pupitre, chat: createChat(), launcher: createLauncher() }),
  );
  pupitre.stop();
  const blocked = html.slice(html.indexOf('data-testid="blocked"'));
  expect(blocked).toContain(`data-testid="agent-${held!.name}"`);
  expect(blocked).toContain('→ held-review');
});

test('stray permissions cover every agent outside the given lists', () => {
  const permission = { id: 'p', tool: 'Bash', input: {} };
  const runners = [
    { session: 's', agent: null, permissions: [permission] },
    { session: 's', agent: 'run', permissions: [permission] },
    { session: 's', agent: 'wait', permissions: [permission] },
    { session: 'other', agent: 'run', permissions: [permission] },
  ] as never;
  expect(strayPermissions(runners, 's', ['wait']).map((item) => item.who)).toEqual(['run']);
});

test('session icons start with the permission mark', () => {
  expect(sessionIcons(null, 1)).toBe('⏸');
  expect(sessionIcons({ turn: 'waiting', waiting: [] }, 2)).toBe('⏸');
  expect(sessionIcons({ turn: 'working', waiting: [] }, 1)).toBe('⏸ ⚙️');
});

test('reordering moves an agent within the queue', () => {
  expect(reorderedQueue(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
  expect(reorderedQueue(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b']);
  expect(reorderedQueue(['a', 'b'], 'a', -1)).toBeNull();
  expect(reorderedQueue(['a', 'b'], 'b', 1)).toBeNull();
  expect(reorderedQueue(['a', 'b'], 'z', 1)).toBeNull();
});

test('the reorder mode toggles, moves on arrows through pinWaiting and leaves on Enter or Esc', async () => {
  const pinned: [string, string[]][] = [];
  const reorder = createReorder(
    { pinWaiting: (session, agents) => (pinned.push([session, agents]), Promise.resolve()) },
    () => ({ session: 's1', waiting: ['a', 'b', 'c'] }),
  );
  expect(reorder.key('ArrowDown', 'a')).toBe(false);
  reorder.toggle();
  expect(reorder.active.value).toBe(true);
  expect(reorder.key('ArrowDown', 'a')).toBe(true);
  expect(reorder.key('ArrowUp', 'c')).toBe(true);
  expect(reorder.key('x', 'c')).toBe(false);
  await flush();
  expect(pinned).toEqual([
    ['s1', ['b', 'a', 'c']],
    ['s1', ['a', 'c', 'b']],
  ]);
  expect(reorder.key('Enter', 'a')).toBe(true);
  expect(reorder.active.value).toBe(false);
  reorder.toggle();
  expect(reorder.key('Escape', 'a')).toBe(true);
  expect(reorder.active.value).toBe(false);
});

test('a rejected reorder is swallowed and reports no move', async () => {
  const reorder = createReorder({ pinWaiting: () => Promise.reject(new Error('refused')) }, () => ({
    session: 's1',
    waiting: ['a', 'b'],
  }));
  expect(await reorder.move('a', 1)).toBe(false);
  reorder.toggle();
  expect(reorder.key('ArrowDown', 'a')).toBe(true);
  await flush();
});

test('an Elsewhere click reveals the target, or selects it without a reveal', () => {
  const revealed: unknown[] = [];
  const selected: unknown[] = [];
  const pupitre = { select: (target: unknown) => selected.push(target) };
  revealTarget(pupitre, (target) => revealed.push(target), 's2');
  expect(revealed).toEqual([{ session: 's2', agent: null }]);
  revealTarget(pupitre, undefined, 's3');
  expect(selected).toEqual([{ session: 's3', agent: null }]);
});

test('+ agent opens the launcher on the session, with its workspace and taken names', async () => {
  const calls: unknown[][] = [];
  const launcher = { open: (...args: unknown[]) => (calls.push(args), Promise.resolve()) };
  await launchAgent(launcher as never, 's1', '', ['plan']);
  await launchAgent(launcher as never, 's1', 'shop', []);
  expect(calls).toEqual([
    ['s1', null, {}, ['plan']],
    ['s1', 'shop', {}, []],
  ]);
});

test('the pupitre lists Waiting, Waiting on agents, Running and Elsewhere', async () => {
  const { html } = await renderPupitre();
  expect(html).toMatch(/data-testid="waiting-title"[^>]*>Waiting · \d+/);
  expect(html).toMatch(/data-testid="elsewhere-title"[^>]*>Elsewhere · \d+/);
  expect(html).toContain('data-testid="new-agent"');
  expect(html).toContain('data-testid="running"');
  expect(html).not.toContain('data-testid="legend"');
  expect(html).not.toContain('Waiting on supervisor');
});

test('Elsewhere starts open and folds from its title', async () => {
  const { html } = await renderPupitre();
  expect(html).toMatch(/data-testid="elsewhere-fold"[^>]*aria-expanded="true"/);
  expect(html).toContain('data-testid="elsewhere"');
});

test('the active workspace decides which waiting items show', async () => {
  const shop = await renderPupitre({ workspace: 'shop' });
  const docs = await renderPupitre({ workspace: 'shop-docs' });
  expect(shop.html).toContain('data-testid="permission-perm-3"');
  expect(shop.html).toContain('data-testid="elsewhere-docs"');
  expect(docs.html).not.toContain('data-testid="permission-perm-3"');
  expect(docs.html).toMatch(/Elsewhere · \d+/);
});

test('Elsewhere leaves out the workspaces not open in tabs', async () => {
  const open = await renderPupitre({ workspace: 'shop', opened: ['shop', 'shop-docs'] });
  const closed = await renderPupitre({ workspace: 'shop', opened: ['shop'] });
  expect(open.html).toContain('data-testid="elsewhere-docs"');
  expect(closed.html).not.toContain('data-testid="elsewhere-docs"');
  expect(closed.html).toMatch(/Elsewhere · 0/);
});
