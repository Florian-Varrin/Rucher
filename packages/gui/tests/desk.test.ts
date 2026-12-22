import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  createClient,
  encodeLine,
  ERROR_CODES,
  handshake,
  memoryTransportPair,
  type MethodResult,
  notification,
  type Transport,
} from '@rucher/protocol';
import snapshotFixture from '@rucher/protocol/fixtures/state.snapshot.json' with { type: 'json' };
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { type Center, createCenter } from '../src/center/center.ts';
import PermissionCard from '../src/desk/PermissionCard.vue';
import DeskView from '../src/desk/Desk.vue';
import {
  createReorder,
  launchAgent,
  reorderedQueue,
  revealTarget,
  submitLaunch,
} from '../src/desk/actions.ts';
import { mainWaits, sessionIcons, strayPermissions } from '../src/desk/status.ts';
import { createDesk, HEARTBEAT_MS } from '../src/desk/store.ts';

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
  };
}

test('the desk loads the fixtures state and answers a permission', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  expect(desk.state.connection).toBe('open');
  expect(desk.state.error).toBeNull();
  const runner = desk.state.snapshot!.runners[0]!;
  expect(runner.permissions.map((permission) => permission.id)).toEqual(['perm-3', 'perm-ask']);

  await desk.resolvePermission('perm-3', 'allow');
  await desk.resolvePermission('perm-ask', 'allow', { 0: 'Redis' });
  expect(desk.state.snapshot!.runners[0]!.permissions).toEqual([]);
});

test('a permission card offers allow for the session with its grants', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const [card] = desk.state.snapshot!.runners[0]!.permissions;
  const html = await renderToString(
    createSSRApp(PermissionCard, { desk, permission: card!, who: 'impl' }),
  );
  expect(html).toContain('Allow once');
  expect(html).toContain('data-testid="permission-allow-session"');
  expect(html).toContain('Bash(pnpm add:*)');
  expect(html).toContain('Asked by the permission mode');
  const bare = {
    id: 'p',
    tool: 'Bash',
    line: 'runs `ls`',
    category: 'run' as const,
    raw: { command: 'ls' },
    toolCallId: 'toolu_p',
  };
  const without = await renderToString(
    createSSRApp(PermissionCard, { desk, permission: bare, who: 'impl' }),
  );
  expect(without).not.toContain('permission-allow-session');
  await desk.resolvePermission(card!.id, 'allow', undefined, 'session');
  expect(desk.state.snapshot!.runners[0]!.permissions.map((item) => item.id)).not.toContain(
    card!.id,
  );
});

test("a question the main asks reads from the permission's question, not its raw input", async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const asked = desk.state.snapshot!.runners[0]!.permissions.find(
    (item) => item.id === 'perm-ask',
  )!;
  const html = await renderToString(
    createSSRApp(PermissionCard, { desk, permission: asked, who: 'cache' }),
  );
  expect(html).toContain('cache asks');
  expect(html).toContain('Which cache store for the sessions?');
  expect(html).toContain('data-testid="ask-option-1-2"');
  expect(html).toContain('data-testid="ask-answer"');
  const plain = await renderToString(
    createSSRApp(PermissionCard, {
      desk,
      permission: { ...asked, question: undefined },
      who: 'cache',
    }),
  );
  expect(plain).not.toContain('ask-answer');
  expect(plain).toContain('data-testid="permission-allow"');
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
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = await desk.createSession('shop', 'ttl');
  expect(session).toMatchObject({ name: 'ttl', workspace: 'shop', kind: 'active' });
  expect(desk.state.sessions.map((item) => item.name)).toEqual([
    'cache',
    'docs',
    'old-search',
    'legacy-import',
    'spike-cache',
    'term-open',
    'term-free',
    'ttl',
  ]);
  expect(desk.state.selected).toEqual({ session: session.id, agent: null });

  const unnamed = await desk.createSession('shop');
  expect(unnamed.name).toBeNull();
  await expect(desk.createSession('shop', 'ttl')).rejects.toThrow(
    'A session named "ttl" already exists',
  );
  expect(desk.state.selected).toEqual({ session: unnamed.id, agent: null });
});

test('the desk shows the harness warning from server.status', async () => {
  const platform = mockPlatform();
  const desk = createDesk({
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
  await desk.start();
  expect(desk.state.warning).toBe('Claude Code is too old');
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
  const desk = createDesk(platform);
  await desk.start();
  expect(desk.state.connection).toBe('open');
  desk.state.activities['cache/stale'] = 'working';
  const seq = desk.state.snapshot!.seq;

  connections[0]!.server.close();
  await flush();
  expect(desk.state.connection).toBe('reconnecting');
  expect(connections).toHaveLength(1);

  await vi.advanceTimersByTimeAsync(500);
  await flush();
  expect(connections).toHaveLength(2);
  expect(desk.state.connection).toBe('open');
  expect(desk.state.activities).toEqual({});
  const methods = connections[1]!.sent.map((request) => request.method);
  expect(methods.slice(0, 4)).toEqual([
    'initialize',
    'state.subscribe',
    'state.snapshot',
    'session.list',
  ]);
  expect(connections[1]!.sent[1]!.params).toEqual({ since: seq });
  desk.stop();
});

test('connecting retries with a growing delay, then clears the error once open', async () => {
  useTimers();
  const { platform, connections } = recordingPlatform({ failures: 2 });
  const desk = createDesk(platform);
  await desk.start();
  expect(desk.state.connection).toBe('connecting');
  expect(desk.state.error).toBe('No Rucher server');

  await vi.advanceTimersByTimeAsync(500);
  expect(desk.state.connection).toBe('connecting');
  await vi.advanceTimersByTimeAsync(999);
  expect(connections).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  await flush();
  expect(connections).toHaveLength(1);
  expect(desk.state.connection).toBe('open');
  expect(desk.state.error).toBeNull();
  desk.stop();
});

test('a stopped desk stays closed', async () => {
  useTimers();
  const { platform, connections } = recordingPlatform();
  const desk = createDesk(platform);
  await desk.start();
  desk.stop();
  await flush();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(connections).toHaveLength(1);
  expect(desk.state.connection).toBe('closed');
});

test('the heartbeat reads the state again only when the feed moved without it', async () => {
  useTimers();
  const { platform, connections, drop } = recordingPlatform();
  const desk = createDesk(platform);
  await desk.start();
  const snapshots = () =>
    connections[0]!.sent.filter((request) => request.method === 'state.snapshot').length;
  const before = snapshots();

  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  await flush();
  expect(connections[0]!.sent.at(-1)).toEqual({ method: 'state.subscribe', params: {} });
  expect(snapshots()).toBe(before);

  drop.changes = true;
  const seq = desk.state.snapshot!.seq;
  await desk.request('session.resume', { session: desk.state.sessions[0]!.id });
  await flush();
  expect(desk.state.snapshot!.seq).toBe(seq);

  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  await flush();
  expect(snapshots()).toBe(before + 1);
  expect(desk.state.snapshot!.seq).toBe(seq + 1);
  desk.stop();
});

test('an attention event notifies with its target', async () => {
  const notified: unknown[] = [];
  let server!: Transport;
  const desk = createDesk({
    ...mockPlatform(),
    connect() {
      const [client, transport] = memoryTransportPair();
      server = transport;
      serveMock(transport);
      return Promise.resolve(client);
    },
    notify: (notification) => notified.push(notification),
  });
  await desk.start();
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!.id;
  const send = (params: Record<string, unknown>) =>
    server.send(encodeLine(notification('attention', params)));
  send({ session, agent: 'plan', reason: 'waiting', title: 'Waiting on supervisor', body: 'plan' });
  send({ session, reason: 'permission', title: 'Permission', body: 'cache' });
  await vi.waitFor(() => expect(notified).toHaveLength(2));
  desk.stop();
  expect(notified).toEqual([
    { title: 'Waiting on supervisor', body: 'plan', target: { session, agent: 'plan' } },
    { title: 'Permission', body: 'cache', target: { session, agent: null } },
  ]);
});

test('the tray counts what waits in server sessions only', async () => {
  const state = structuredClone(snapshotFixture.response.result) as MethodResult<'state.snapshot'>;
  const server = state.workspaces[0]!.sessions[0]!;
  server.waitingCount = 2;
  state.workspaces[0]!.sessions.push({
    ...structuredClone(server),
    id: 'terminal',
    mode: 'interactive',
    waitingCount: 5,
  });
  const counts: number[] = [];
  const desk = createDesk({
    ...mockPlatform(),
    connect() {
      const [client, transport] = memoryTransportPair();
      serveMock(transport, state);
      return Promise.resolve(client);
    },
    setWaiting: (count) => counts.push(count),
  });
  await desk.start();
  desk.stop();
  expect(counts.at(-1)).toBe(2);
});

async function renderDesk(
  props: { workspace?: string | null; opened?: string[]; center?: Center } = {},
) {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const html = await renderToString(
    createSSRApp(DeskView, {
      desk,
      ...props,
    }),
  );
  desk.stop();
  return { html, desk };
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

test('a permission of a running agent shows once, in Waiting under its agent name', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const runner = desk.state.snapshot!.runners[0]!;
  const sessionView = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const running = sessionView.agents.find((agent) => agent.status === 'running')!;
  expect(sessionView.waiting.map((agent) => agent.name)).not.toContain(running.name);
  runner.permissions = [];
  const held = {
    id: 'perm-run',
    tool: 'Bash',
    line: 'runs `ls`',
    category: 'run' as const,
    raw: { command: 'ls' },
    toolCallId: 'toolu_run',
  };
  desk.state.snapshot!.runners.push({
    ...runner,
    agent: running.name,
    permissions: [held],
  } as never);
  const html = await renderToString(createSSRApp(DeskView, { desk }));
  desk.stop();
  expect(html.split('data-testid="permission-perm-run"')).toHaveLength(2);
  expect(html).not.toContain('data-testid="running"');
  const card = html.slice(html.indexOf('data-testid="permission-perm-run"'));
  expect(card.slice(0, card.indexOf('</div>'))).toContain(running.name);
});

test('an agent held by a review is not on the Desk', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const sessionView = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const [held] = sessionView.waiting;
  sessionView.waiting = sessionView.waiting.slice(1);
  sessionView.blocked = [
    { ...held!, blocked: true, blockedOn: 'held-review', awaiting: 'held-review' } as never,
  ];
  const html = await renderToString(createSSRApp(DeskView, { desk }));
  desk.stop();
  expect(html).not.toContain(`data-testid="agent-${held!.name}"`);
  expect(html).not.toContain(`data-testid="next-${held!.name}"`);
  expect(html).not.toContain('data-testid="blocked"');
});

test('an apply agent the Main line is about has no row and no next on the Desk', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const sessionView = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const [done] = sessionView.waiting;
  sessionView.waiting = sessionView.waiting.slice(1);
  sessionView.agents = sessionView.agents.map((agent) =>
    agent.name === done!.name ? ({ ...agent, status: 'apply' } as never) : agent,
  );
  sessionView.main = {
    ...sessionView.main!,
    text: `${done!.name}: applying the patch`,
  };
  const html = await renderToString(createSSRApp(DeskView, { desk }));
  desk.stop();
  expect(html).not.toContain(`data-testid="agent-${done!.name}"`);
  expect(html).not.toContain(`data-testid="next-${done!.name}"`);
  expect(html).not.toContain('data-testid="running"');
});

test('a main waiting on the supervisor or failed is a Waiting row, and counts in Elsewhere', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const sessionView = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  sessionView.turn = 'waiting';
  const waiting = await renderToString(createSSRApp(DeskView, { desk }));
  expect(waiting).toContain('data-testid="main-waiting"');
  expect(waiting).toContain('cache · waiting on supervisor');
  sessionView.turn = 'failed';
  const failed = await renderToString(createSSRApp(DeskView, { desk }));
  expect(failed).toContain('cache · turn failed');
  sessionView.turn = 'working';
  const working = await renderToString(createSSRApp(DeskView, { desk }));
  expect(working).not.toContain('data-testid="main-waiting"');
  expect(mainWaits({ turn: 'waiting' })).toBe(true);
  expect(mainWaits({ turn: 'failed' })).toBe(true);
  expect(mainWaits({ turn: 'working' })).toBe(false);
  expect(mainWaits(null)).toBe(false);
  desk.stop();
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
  const desk = { select: (target: unknown) => selected.push(target) };
  revealTarget(desk, (target) => revealed.push(target), 's2');
  expect(revealed).toEqual([{ session: 's2', agent: null }]);
  revealTarget(desk, undefined, 's3');
  expect(selected).toEqual([{ session: 's3', agent: null }]);
});

test('asking the main and launching both show the main, a refusal moves nothing', async () => {
  const selected: unknown[] = [];
  const on = (agent: string | null) =>
    ({
      state: { selected: { session: 's1', agent } },
      select: (target: unknown) => selected.push(target),
    }) as never;
  const desk = on('plan');
  const launcher = (step: string, result: unknown) =>
    ({
      state: { session: 's1', step },
      ask: () => Promise.resolve(step === 'request' ? result : null),
      launch: () => Promise.resolve(step === 'proposal' ? result : null),
    }) as never;
  await submitLaunch(desk, launcher('proposal', { agent: { name: 'audit' } }));
  await submitLaunch(desk, launcher('request', 4));
  expect(selected).toEqual([
    { session: 's1', agent: null },
    { session: 's1', agent: null },
  ]);
  await submitLaunch(desk, launcher('proposal', null));
  await submitLaunch(desk, launcher('request', null));
  await submitLaunch(on(null), launcher('proposal', { agent: { name: 'audit' } }));
  expect(selected).toHaveLength(2);
});

test('an open agent that closes gives way to the main, one not listed yet stays selected', async () => {
  const { platform } = recordingPlatform();
  let listed = true;
  const desk = createDesk({
    ...platform,
    async connect() {
      const transport = await platform.connect();
      return {
        ...transport,
        onLine: (listener) =>
          transport.onLine((line) => {
            const message = JSON.parse(line);
            for (const workspace of listed ? [] : (message.result?.workspaces ?? [])) {
              for (const session of workspace.sessions ?? []) session.agents = [];
            }
            listener(JSON.stringify(message));
          }),
      };
    },
  });
  await desk.start();
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  desk.select({ session: session.id, agent: 'not-listed' });
  await desk.refresh();
  expect(desk.state.selected).toEqual({ session: session.id, agent: 'not-listed' });
  const agent = session.agents[0]!.name;
  desk.select({ session: session.id, agent });
  await desk.refresh();
  expect(desk.state.selected).toEqual({ session: session.id, agent });
  listed = false;
  await desk.refresh();
  expect(desk.state.selected).toEqual({ session: session.id, agent: null });
  desk.stop();
});

test('the launcher opens on the session, with its workspace', async () => {
  const calls: unknown[][] = [];
  const launcher = { open: (...args: unknown[]) => (calls.push(args), Promise.resolve()) };
  await launchAgent(launcher as never, 's1', '');
  await launchAgent(launcher as never, 's1', 'shop');
  expect(calls).toEqual([
    ['s1', null, {}],
    ['s1', 'shop', {}],
  ]);
});

test('the desk lists Waiting and Elsewhere only', async () => {
  const { html } = await renderDesk();
  expect(html).toMatch(/data-testid="waiting-title"[^>]*>Waiting · \d+/);
  expect(html).toMatch(/data-testid="elsewhere-title"[^>]*>Elsewhere · \d+/);
  for (const gone of ['new-agent', 'running', 'blocked', 'main-line', 'agent-context', 'legend']) {
    expect(html).not.toContain(`data-testid="${gone}"`);
  }
  expect(html).not.toContain('Waiting on agents');
});

test('Elsewhere leaves out a session with nothing to do', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const docs = desk.state
    .snapshot!.workspaces.flatMap((workspace) => workspace.sessions)
    .find((session) => session.name === 'docs')!;
  desk.select({ session: desk.state.sessions[0]!.id, agent: null });
  const shop = await renderToString(
    createSSRApp(DeskView, { desk, workspace: 'shop', opened: ['shop', 'shop-docs'] }),
  );
  expect(shop).toContain('data-testid="elsewhere-docs"');
  const summary = desk.state.sessions.find((session) => session.name === 'docs')!;
  summary.activity = 'idle';
  docs.waiting = [];
  docs.turn = null;
  const idle = await renderToString(
    createSSRApp(DeskView, { desk, workspace: 'shop', opened: ['shop', 'shop-docs'] }),
  );
  expect(idle).not.toContain('data-testid="elsewhere-docs"');
  summary.activity = 'waiting';
  docs.turn = 'waiting';
  const asking = await renderToString(
    createSSRApp(DeskView, { desk, workspace: 'shop', opened: ['shop', 'shop-docs'] }),
  );
  expect(asking).toContain('data-testid="elsewhere-docs"');
  desk.stop();
});

test('Elsewhere starts open and folds from its title', async () => {
  const { html } = await renderDesk();
  expect(html).toMatch(/data-testid="elsewhere-fold"[^>]*aria-expanded="true"/);
  expect(html).toContain('data-testid="elsewhere"');
});

test('the active workspace decides which waiting items show', async () => {
  const shop = await renderDesk({ workspace: 'shop' });
  const docs = await renderDesk({ workspace: 'shop-docs' });
  expect(shop.html).toContain('data-testid="permission-perm-3"');
  expect(shop.html).toContain('data-testid="elsewhere-docs"');
  expect(docs.html).not.toContain('data-testid="permission-perm-3"');
  expect(docs.html).toMatch(/Elsewhere · \d+/);
});

test('Elsewhere leaves out the workspaces not open in tabs', async () => {
  const open = await renderDesk({ workspace: 'shop', opened: ['shop', 'shop-docs'] });
  const closed = await renderDesk({ workspace: 'shop', opened: ['shop'] });
  expect(open.html).toContain('data-testid="elsewhere-docs"');
  expect(closed.html).not.toContain('data-testid="elsewhere-docs"');
  expect(closed.html).toMatch(/Elsewhere · 0/);
});

test('a ready launch proposal waits on the human, a requested one is only a line', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const sessionView = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const count = (html: string) => Number(/Waiting · (\d+)/.exec(html)![1]);
  const before = count(await renderToString(createSSRApp(DeskView, { desk })));
  const createdAt = '2026-01-01T00:00:00Z';
  sessionView.proposals = [
    {
      id: 3,
      status: 'ready',
      request: { instruction: 'Audit the TTLs' },
      label: 'Audit the TTLs',
      problem: null,
      fields: { name: 'ttl-audit', task: 'Audit the TTLs' },
      createdAt,
    },
    {
      id: 4,
      status: 'requested',
      request: { instruction: 'Bench it. Twice.' },
      label: 'Bench it.',
      problem: null,
      fields: null,
      createdAt,
    },
  ];
  const html = await renderToString(createSSRApp(DeskView, { desk }));
  desk.stop();
  expect(count(html)).toBe(before + 1);
  expect(html).toContain('data-testid="launch-proposal-ready-3"');
  expect(html).toContain('launch proposal ready · ttl-audit');
  expect(html).toContain('preparing · Bench it.');
  expect(html).toContain('data-testid="launch-proposal-requested-4"');
});

test('selecting a detached server session never resumes it', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const detached = desk.state.sessions.find(
    (item) => item.mode === 'server' && item.attachedTo == null,
  );
  expect(detached).toBeDefined();
  desk.select({ session: detached!.id, agent: null });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(desk.state.selected?.session).toBe(detached!.id);
  expect(desk.state.sessions.find((item) => item.id === detached!.id)?.attachedTo).toBeNull();
  desk.stop();
});
