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
import { createCenter } from '../src/center/center.ts';
import PermissionCard from '../src/desk/PermissionCard.vue';
import JobsPanel from '../src/desk/JobsPanel.vue';
import { launchAgent, openItem, submitLaunch } from '../src/desk/actions.ts';
import { jobGroups, waitingLines } from '../src/desk/jobs.ts';
import { createChat } from '../src/chat/store.ts';
import { treeOf } from '../src/tree/tree.ts';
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

async function renderPanel(desk: ReturnType<typeof createDesk>, name = 'cache'): Promise<string> {
  const session = treeOf(desk.state)
    .flatMap((workspace) => workspace.sessions)
    .find((item) => item.name === name)!;
  return renderToString(createSSRApp(JobsPanel, { desk, chat: createChat(), session }));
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

test('the jobs panel lists what the server says waits, then each open job', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const view = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const html = await renderPanel(desk);
  desk.stop();
  expect(view.pending.length).toBeGreaterThan(0);
  expect(html).toContain('Waiting on supervisor');
  expect(html).toMatch(new RegExp(`data-testid="waiting-count"[^>]*>${view.pending.length}<`));
  for (const item of view.pending) expect(html).toContain(`data-testid="item-${item.id}"`);
  for (const job of view.jobs) expect(html).toContain(`data-testid="job-${job.id}"`);
  for (const agent of view.agents) expect(html).toContain(`data-testid="agent-${agent.name}"`);
});

test('a list row is one control that opens, with no action inside it', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const html = await renderPanel(desk);
  desk.stop();
  const rows = html.match(/<li[\s>][\s\S]*?<\/li>/g)!;
  for (const row of rows) {
    expect(row.match(/<button/g)?.length ?? 0).toBeLessThanOrEqual(1);
    if (row.includes('<button')) expect(row).toMatch(/<button[^>]*class="[^"]*row/);
  }
});

test('an agent row shows the run tag and the context the server says, the effort kept whole', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const view = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const agent = view.agents[0]!;
  Object.assign(agent, { runTag: 'cc·fork·opus·medium', contextTokens: 48_000 });
  view.jobs = [{ ...view.jobs[0]!, finished: [{ name: 'old-plan', abbr: 'pl' }] }];
  const html = await renderPanel(desk);
  desk.stop();
  const row = html.slice(html.indexOf(`data-testid="agent-${agent.name}"`));
  expect(row).toMatch(/class="head"[^>]*>cc·fork·opus<\/span><span class="tail"[^>]*>·medium</);
  expect(row).toMatch(new RegExp(`data-testid="context-${agent.name}"[^>]*>48k<`));
  expect(html).toContain('data-testid="finished-old-plan"');
});

test('agents no job lists are kept under their own group', () => {
  const agents = [{ name: 'a' }, { name: 'b' }] as never;
  const job = { id: 4, title: 'Cache', agents: ['b'], finished: [] } as never;
  expect(
    jobGroups({ jobs: [job], agents }).map((group) => [
      group.title,
      group.agents.map((agent) => agent.name),
    ]),
  ).toEqual([
    ['Cache', ['b']],
    ['No job', ['a']],
  ]);
});

test('a waiting row reads its job then who asks, and without a job the item itself', () => {
  const item = { title: 'ioredis asks', text: '\nWhich client?\nMore', job: null } as never;
  expect(waitingLines(item)).toEqual({ work: 'ioredis asks', what: 'Which client?' });
  expect(waitingLines({ ...(item as object), job: { id: 1, title: 'Cache' } } as never)).toEqual({
    work: 'Cache',
    what: 'ioredis asks',
  });
});

test('a held tool call says what it asks, not only who', () => {
  const item = {
    type: 'permission',
    title: 'audit asks',
    text: 'runs pnpm audit',
    job: { id: 1, title: 'Audit' },
  } as never;
  expect(waitingLines(item)).toEqual({ work: 'Audit', what: 'audit asks · runs pnpm audit' });
});

test('nothing waiting says so', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const view = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  view.pending = [];
  const html = await renderPanel(desk);
  desk.stop();
  expect(html).toContain('Nothing waiting');
  expect(html).not.toContain('data-testid="waiting-count"');
});

test('a launch request being prepared is a line, not a waiting row', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const view = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  view.proposals = [
    {
      id: 4,
      status: 'requested',
      request: { instruction: 'Bench it. Twice.' },
      label: 'Bench it.',
      problem: null,
      fields: null,
      createdAt: '2026-01-01T00:00:00Z',
    },
  ];
  const html = await renderPanel(desk);
  desk.stop();
  expect(html).toContain('data-testid="launch-proposal-requested-4"');
  expect(html).toContain('preparing · Bench it.');
});

test('opening an item docks a permission and shows an agent gesture in the session', async () => {
  const selected: unknown[] = [];
  const desk = { select: (target: unknown) => selected.push(target), state: {} } as never;
  const center = createCenter();
  const launcher = {} as never;
  const session = { id: 's1', served: true, view: { agents: [{ name: 'plan' }] } } as never;
  const open = (item: object) => openItem(desk, center, launcher, session, item as never);
  await open({ id: 'permission:p1', type: 'permission', agent: null });
  expect(center.state.view).toEqual({ type: 'permission', session: 's1', id: 'p1' });
  await open({ id: 'question:1:1', type: 'question', agent: 'plan' });
  expect(center.state.view).toEqual({ type: 'questions', session: 's1', agent: 'plan' });
  await open({ id: 'finding:1:1', type: 'finding', agent: 'plan' });
  expect(center.state.view).toEqual({ type: 'triage', session: 's1', agent: 'plan' });
  expect(selected).toEqual(Array(3).fill({ session: 's1', agent: null }));
  center.close();
  await openItem(
    desk,
    center,
    launcher,
    { ...(session as object), served: false } as never,
    {
      id: 'agent:1',
      type: 'report',
      agent: 'plan',
    } as never,
  );
  expect(center.state.view).toEqual({ type: 'chat' });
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
