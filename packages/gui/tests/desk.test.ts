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
import JobGraph from '../src/modal/JobGraph.vue';
import PlanView from '../src/modal/PlanView.vue';
import { createModal } from '../src/modal/store.ts';
import JobsPanel from '../src/desk/JobsPanel.vue';
import { launchAgent, submitLaunch } from '../src/desk/actions.ts';
import { entriesOf, jobGroups, waitingLines, waitingRows } from '../src/desk/jobs.ts';
import { agentWorks } from '../src/chat/activity.ts';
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
  };
}

test('the desk loads the fixtures state and answers a permission', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  expect(desk.state.connection).toBe('open');
  expect(desk.state.error).toBeNull();
  const runner = desk.state.snapshot!.runners[0]!;
  expect(runner.permissions.map((permission) => permission.id)).toEqual(['perm-3', 'perm-ask']);

  await desk.request('permission.resolve', { id: 'perm-3', decision: 'allow' });
  await desk.request('permission.resolve', {
    id: 'perm-ask',
    decision: 'allow',
    answers: { 0: 'Redis' },
  });
  await desk.refresh();
  expect(desk.state.snapshot!.runners[0]!.permissions).toEqual([]);
});

test('a message queued for the session reads the runners again', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server);
  const desk = createDesk({ ...mockPlatform(), connect: () => Promise.resolve(client) });
  await desk.start();
  const before = desk.state.snapshot;
  const queued = { messageId: 'm1', text: 'later', at: '2026-01-01T00:00:00Z', state: 'queued' };
  server.send(encodeLine(notification('chat.queued', { session: 'cache', ...queued })));
  await vi.waitFor(() => expect(desk.state.snapshot).not.toBe(before));
  desk.stop();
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

  await expect(
    desk.request('session.create', { workspace: 'shop', kind: 'active' }),
  ).rejects.toThrow('An active session needs a name');
  await expect(desk.createSession('shop', 'ttl')).rejects.toThrow(
    'A session named "ttl" already exists',
  );
  expect(desk.state.selected).toEqual({ session: session.id, agent: null });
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

test('the desk keeps the notice of a data folder that is not the real one', async () => {
  const platform = mockPlatform();
  const data = { folder: '~/shop-try', real: false, notice: 'Test data · ~/shop-try' };
  const desk = createDesk({
    ...platform,
    async connect() {
      const transport = await platform.connect();
      return {
        ...transport,
        onLine: (listener) =>
          transport.onLine((line) =>
            listener(line.replace('"mcp":', `"data":${JSON.stringify(data)},"mcp":`)),
          ),
      };
    },
  });
  await desk.start();
  expect(desk.state.testData).toEqual({ folder: data.folder, notice: data.notice });
});

interface Connection {
  server: Transport;
  sent: { method: string; params: Record<string, unknown> }[];
}

// Every connection reaches the same mock state, as a restarted server reads the same Carnet.
function recordingPlatform(
  options: { failures?: number; onSend?: (method: string, server: Transport) => void } = {},
) {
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
          options.onSend?.(method, server);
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

function agentStatus(server: Transport, agent: string, activity: string | null): void {
  const since = '2026-01-01T00:00:00Z';
  server.send(
    encodeLine(notification('agent.status', { session: 'cache', agent, activity, since })),
  );
}

test('an activity told while a reconnect reads the state is kept', async () => {
  useTimers();
  let reconnecting = false;
  const { platform, connections } = recordingPlatform({
    onSend(method, server) {
      if (reconnecting && method === 'state.snapshot') agentStatus(server, 'late', 'working');
    },
  });
  const desk = createDesk(platform);
  await desk.start();
  reconnecting = true;
  connections[0]!.server.close();
  await flush();
  await vi.advanceTimersByTimeAsync(500);
  await flush();
  expect(desk.state.connection).toBe('open');
  expect(desk.state.activities).toEqual({ 'cache/late': 'working' });
  desk.stop();
});

test('a runner gone does not work, whatever the last snapshot says', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server);
  const desk = createDesk({ ...mockPlatform(), connect: () => Promise.resolve(client) });
  await desk.start();
  desk.state.snapshot!.runners = [
    {
      session: 'cache',
      agent: 'gone',
      harness: 'claude-code',
      activity: 'working',
      permissions: [],
    },
  ];
  expect(agentWorks(desk.state, 'cache', 'gone')).toBe(true);
  agentStatus(server, 'gone', null);
  await vi.waitFor(() => expect(agentWorks(desk.state, 'cache', 'gone')).toBe(false));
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
  send({ session, agent: 'plan', reason: 'waiting', title: 'Waiting on you', body: 'plan' });
  send({ session, reason: 'permission', title: 'Permission', body: 'cache' });
  await vi.waitFor(() => expect(notified).toHaveLength(2));
  desk.stop();
  expect(notified).toEqual([
    { title: 'Waiting on you', body: 'plan', target: { session, agent: 'plan' } },
    { title: 'Permission', body: 'cache', target: { session, agent: null } },
  ]);
});

async function renderPanel(desk: ReturnType<typeof createDesk>, name = 'cache'): Promise<string> {
  const session = treeOf(desk.state)
    .flatMap((workspace) => workspace.sessions)
    .find((item) => item.name === name)!;
  return renderToString(createSSRApp(JobsPanel, { desk, chat: createChat(), session }));
}

test('the jobs panel lists what the server says waits, then each open job', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const view = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const html = await renderPanel(desk);
  desk.stop();
  expect(view.pending.length).toBeGreaterThan(0);
  expect(html).toContain('Waiting on you');
  expect(view.entries!.length).toBeLessThan(view.pending.length);
  expect(html).toMatch(new RegExp(`data-testid="waiting-count"[^>]*>${view.entries!.length}<`));
  for (const entry of view.entries!) expect(html).toContain(`data-testid="item-${entry.items[0]}"`);
  expect(html).toContain('2 findings, 1 blocking');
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
    // A heavy command opens nothing: its button only starts it.
    if (row.includes('data-testid="command-')) continue;
    if (row.includes('<button')) expect(row).toMatch(/<button[^>]*class="[^"]*row/);
  }
});

test('an agent row shows the run tag and the context the server says, the effort kept whole', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const view = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const agent = view.agents[0]!;
  Object.assign(agent, {
    runTag: 'cc·fork·opus-5-6·medium',
    runLabel: 'claude·fork·opus·medium',
    doing: '2 questions',
    contextTokens: 48_000,
  });
  view.jobs = [{ ...view.jobs[0]!, finished: [{ name: 'old-plan', abbr: 'pl' }] }];
  const html = await renderPanel(desk);
  desk.stop();
  const row = html.slice(html.indexOf(`data-testid="agent-${agent.name}"`));
  expect(row).toMatch(/class="head"[^>]*>claude·fork·opus<\/span><span class="tail"[^>]*>·medium</);
  expect(row).toMatch(/data-testid="agent-what"[^>]*>2 questions</);
  expect(row).toMatch(new RegExp(`data-testid="context-${agent.name}"[^>]*>48k<`));
  expect(html).toContain('data-testid="finished-fold"');
  expect(html).toContain('1 finished');
});

test('an orchestrator row shows the words of its role where a kind goes', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const agent = desk.state.snapshot!.workspaces[0]!.sessions[0]!.agents[0]!;
  Object.assign(agent, { role: 'orchestrator', kind: 'orchestrator', abbr: 'orc' });
  const html = await renderPanel(desk);
  desk.stop();
  const row = html.slice(html.indexOf(`data-testid="agent-${agent.name}"`));
  expect(row).toContain('[orc]');
  expect(html).toContain(`Agent ${agent.name}, orchestrator,`);
});

test('only the hourglass of an agent whose turn runs turns into a spinner', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const view = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const agent = view.agents[0]!;
  desk.state.snapshot!.runners = [];
  const key = `${view.id}/${agent.name}`;
  async function mark(
    status: typeof agent.status,
    activity: string | undefined,
    blocked = false,
  ): Promise<string> {
    Object.assign(agent, { status, blocked });
    if (activity) desk.state.activities[key] = activity;
    else delete desk.state.activities[key];
    const html = await renderPanel(desk);
    const row = html.slice(html.indexOf(`data-testid="agent-${agent.name}"`));
    return /<span class="([^"]*mark)"[^>]*><span class="glyph"[^>]*>([^<]*)</
      .exec(row)!
      .slice(1)
      .join(' ');
  }
  expect(await mark('running', 'working')).toBe('spins mark ⏳');
  expect(await mark('running', undefined)).toBe('mark ⏳');
  expect(await mark('running', 'idle')).toBe('mark ⏳');
  expect(await mark('running', 'waiting')).toBe('mark ⏳');
  expect(await mark('review', 'working')).toBe('mark 👀');
  expect(await mark('review', undefined)).toBe('mark 👀');
  expect(await mark('running', 'working', true)).toBe('mark 🚧');
  desk.state.connection = 'reconnecting';
  expect(await mark('running', 'working')).toBe('mark ⏳');
  desk.state.connection = 'open';
  expect(await mark('running', 'working')).toBe('spins mark ⏳');
  desk.stop();
});

test("an agent row says how often it was compacted, and nothing when it wasn't", async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const agent = desk.state.snapshot!.workspaces[0]!.sessions[0]!.agents[0]!;
  Object.assign(agent, { compactions: 3, compactionsText: 'compacted 3 times' });
  const compacted = await renderPanel(desk);
  Object.assign(agent, { compactions: 0, compactionsText: null });
  const never = await renderPanel(desk);
  desk.stop();
  const testid = `data-testid="compactions-${agent.name}"`;
  expect(compacted).toMatch(new RegExp(`${testid}[^>]*>compacted 3 times<`));
  expect(compacted).toContain(`, ${agent.status}, compacted 3 times`);
  expect(never).not.toContain(testid);
});

test('an agent row colours the context and names the hint, outside what waits on the user', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const agent = desk.state.snapshot!.workspaces[0]!.sessions[0]!.agents[0]!;
  const hint = 'Consider splitting redis-client';
  Object.assign(agent, { contextTokens: 340_000, contextHint: null });
  const plain = await renderPanel(desk);
  Object.assign(agent, { contextHint: hint });
  const warned = await renderPanel(desk);
  desk.stop();
  expect(plain).not.toContain(hint);
  expect(warned).toMatch(
    new RegExp(`class="warn context"[^>]*data-testid="context-${agent.name}" title="${hint}"`),
  );
  expect(warned).toMatch(new RegExp(`aria-label="Agent ${agent.name},[^"]*, ${hint}"`));
  // The label and the tooltip of its own row, and nowhere else.
  expect(warned.split(hint)).toHaveLength(3);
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
    agent: 'audit',
    what: 'permission',
    title: 'audit asks',
    text: 'runs pnpm audit',
    job: { id: 1, title: 'Audit' },
  } as never;
  expect(waitingLines(item)).toEqual({ work: 'Audit', what: 'audit · permission' });
});

test('a row joins an entry of the server to its items, never grouping them itself', () => {
  const item = (id: string) => ({ id, what: 'finding' }) as never;
  const items = [item('finding:1:1'), item('finding:1:2'), item('finding:1:3')];
  const entry = {
    id: 'finding:1',
    items: ['finding:1:1', 'finding:1:2'],
    count: 2,
    blocking: 1,
    what: '2 findings, 1 blocking',
  };
  expect(waitingRows([entry], items)).toEqual([{ entry, items: items.slice(0, 2) }]);
  // An older server lists none.
  expect(entriesOf(items, undefined).map((one) => one.items)).toEqual([
    ['finding:1:1'],
    ['finding:1:2'],
    ['finding:1:3'],
  ]);
});

test('the panel writes one row per entry, with its words', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const view = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const [first, second] = view.pending.filter((item) => item.agent);
  view.entries = [
    { id: 'both', items: [first!.id, second!.id], count: 2, blocking: 0, what: '2 questions' },
  ];
  const html = await renderPanel(desk);
  desk.stop();
  expect(html).toMatch(/data-testid="waiting-count"[^>]*>1</);
  expect(html).toContain('2 questions');
  expect(html).not.toContain(`data-testid="item-${second!.id}"`);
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

test('asking the main and launching both show the main, a refusal moves nothing', async () => {
  const selected: unknown[] = [];
  const on = (session: string) =>
    ({
      state: { selected: { session, agent: null } },
      select: (target: unknown) => selected.push(target),
    }) as never;
  const desk = on('s2');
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
  await submitLaunch(on('s1'), launcher('proposal', { agent: { name: 'audit' } }));
  expect(selected).toHaveLength(2);
});

test('a proposal launched with a preset says its warnings', async () => {
  const shown: string[] = [];
  const launched = (warnings?: string[]) =>
    submitLaunch(
      { state: { selected: { session: 's1', agent: null } }, select: () => {} } as never,
      {
        state: { session: 's1', step: 'proposal' },
        ask: () => Promise.resolve(null),
        launch: () => Promise.resolve({ agent: { name: 'audit' }, warnings }),
      } as never,
      { show: (line) => shown.push(line) },
    );
  await launched(['Preset feature, text: replaced']);
  await launched();
  expect(shown).toEqual(['audit launched. Preset feature, text: replaced']);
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

test('the session shown last is selected again, unless one was asked for', async () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  const first = createDesk(mockPlatform(), { storage });
  await first.start();
  const session = await first.createSession('shop', 'ttl');
  await vi.waitFor(() => expect([...kept.values()]).toEqual([session.id]));
  const last = first.state.sessions.find((item) => item.name === 'docs')!;
  first.stop();

  kept.set('rucher.gui.session', last.id);
  const second = createDesk(mockPlatform(), { storage });
  await second.start();
  await vi.waitFor(() => expect(second.state.selected?.session).toBe(last.id));
  second.stop();

  const gone = createDesk(mockPlatform(), { storage });
  kept.set('rucher.gui.session', 'gone');
  await gone.start();
  await vi.waitFor(() => expect(gone.state.selected).not.toBeNull());
  expect(gone.state.selected!.session).not.toBe('gone');
  gone.stop();
});

test('a job says where it lands, only when the server does', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  expect(await renderPanel(desk)).not.toContain('job-destination');
  const view = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  view.jobs[0]!.destination = { label: 'feature/carts', note: 'Checked out elsewhere' };
  const html = await renderPanel(desk);
  desk.stop();
  expect(html).toContain('job-destination');
  expect(html).toContain('feature/carts');
  expect(html).toContain('Checked out elsewhere');
});

test('the job and plan windows say where the job lands, over what starts work', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const job = session.jobs[0]!;
  job.progress = { text: '0 of 2 steps', plan: 'cart' };
  const windows = () =>
    Promise.all([
      renderToString(createSSRApp(JobGraph, { desk, session: session.id, job: job.id })),
      renderToString(
        createSSRApp(PlanView, {
          desk,
          modal: createModal(undefined, {}),
          session: session.id,
          agent: 'cart',
          served: true,
        }),
      ),
    ]);
  for (const html of await windows()) expect(html).not.toContain('feature/carts');
  job.destination = { label: 'feature/carts' };
  for (const html of await windows()) expect(html).toContain('feature/carts');
  desk.stop();
});
