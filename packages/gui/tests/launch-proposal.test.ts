import { expect, test, vi } from 'vite-plus/test';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { type Client, createClient, handshake, memoryTransportPair } from '@rucher/protocol';
import ItemDock from '../src/item/ItemDock.vue';
import { createSeries } from '../src/item/store.ts';
import LaunchProposal from '../src/launch/LaunchProposal.vue';
import { createChat } from '../src/chat/store.ts';
import { createLauncher } from '../src/launch/store.ts';
import { type MockSecond, serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { createDesk } from '../src/desk/store.ts';

const SESSION = '0f8c1a2e-5b7d-4c3a-9e21-6d4f8a0b2c11';

function mockPlatform(second?: MockSecond): Platform {
  return {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server, undefined, undefined, second ? { second } : {});
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
  };
}

// No DOM here: the proposal is rendered on the server side, and its keys and clicks are
// played through the store calls they make.
test('picking a kind asks launch.suggest, the proposal shows the line, and launching creates the agent', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const request = vi.spyOn(rpc, 'request');
  const launcher = createLauncher();
  launcher.attach(rpc);

  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs' });
  const render = () =>
    renderToString(createSSRApp(LaunchProposal, { desk, chat: createChat(), launcher }));
  let html = await render();
  expect(html).toContain('data-testid="launch-kind-research"');
  expect(html).toContain('data-testid="launch-selector"');
  expect(html).not.toContain('data-testid="launch-mission"');
  expect(html).toContain('data-testid="launch-attach-plan:redis-plan"');
  expect(html).not.toContain('data-testid="launch-summary"');

  launcher.state.form.pick = 'research';
  await launcher.direct();
  await vi.waitFor(() => expect(launcher.state.suggestion).not.toBeNull());
  expect(request.mock.calls.map((call) => call[0])).toContain('launch.suggest');
  html = await render();
  expect(html).toContain('data-testid="launch-summary"');
  expect(html).toContain('research · fork');

  const result = await launcher.launch();
  expect(request).toHaveBeenCalledWith(
    'agent.create',
    expect.objectContaining({ typed: 'Audit the TTLs' }),
  );
  expect(result?.agent.kind).toBe('research');
});

test('asking the main shows a ready proposal that launches with its id', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const request = vi.spyOn(rpc, 'request');
  const launcher = createLauncher();
  launcher.attach(rpc);

  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs. Then report.', pick: 'research' });
  const id = await launcher.ask();
  expect(id).toBeGreaterThan(0);
  expect(request).toHaveBeenCalledWith(
    'launch.request',
    expect.objectContaining({ instruction: 'Audit the TTLs. Then report.', kind: 'research' }),
  );

  const proposals = async () =>
    (await rpc.request('state.snapshot', {})).workspaces
      .flatMap((workspace) => workspace.sessions)
      .find((view) => view.id === SESSION)!.proposals;
  await vi.waitFor(async () => expect((await proposals())[0]?.status).toBe('ready'));
  const [proposal] = await proposals();

  await launcher.openProposal(SESSION, 'shop', proposal!);
  expect(launcher.state.step).toBe('proposal');
  expect(launcher.state.proposal).toBe(id);
  expect(launcher.state.form.label).toBe('Audit the TTLs.');
  expect(launcher.state.suggestion?.models.length).toBeGreaterThan(0);
  const html = await renderToString(
    createSSRApp(LaunchProposal, { desk, chat: createChat(), launcher }),
  );
  expect(html).toContain('data-testid="launch-summary"');
  expect(html).toContain('data-testid="launch-dismiss"');
  expect(html).toContain('research · fork');
  expect(html).not.toContain('data-testid="launch-proposal-reason"');
  await launcher.openProposal(SESSION, 'shop', { ...proposal!, problem: 'No repo chosen' });
  expect(
    await renderToString(createSSRApp(LaunchProposal, { desk, chat: createChat(), launcher })),
  ).toContain('No repo chosen');

  const render = () =>
    renderToString(createSSRApp(LaunchProposal, { desk, chat: createChat(), launcher }));
  expect(await render()).toContain('aria-label="What the agent is held to"');
  expect(launcher.state.brief).toEqual([
    { label: 'Why', text: proposal!.fields!.why },
    { label: 'Done when', text: proposal!.fields!.done },
    { label: 'Budget', text: '600k tokens · 2 h' },
  ]);
  const bare = { ...proposal!.fields!, why: undefined, done: '  ', budget: undefined };
  await launcher.openProposal(SESSION, 'shop', {
    ...proposal!,
    fields: bare,
    budgetText: undefined,
  });
  expect(await render()).not.toContain('data-testid="launch-brief"');
  await launcher.openProposal(SESSION, 'shop', proposal!);
  launcher.setMission('Only the cart TTLs.');

  const result = await launcher.launch();
  expect(request).toHaveBeenCalledWith('agent.create', expect.objectContaining({ proposal: id }));
  const [, sent] = request.mock.calls.find((call) => call[0] === 'agent.create')!;
  expect(sent).not.toHaveProperty('why');
  expect(sent).not.toHaveProperty('done');
  expect(sent).not.toHaveProperty('budget');
  expect(sent).not.toHaveProperty('typed');
  expect(result?.agent.kind).toBe('research');
  expect(await proposals()).toEqual([]);
});

test('after launch direct the name and the suggestion arrive together', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const launcher = createLauncher();
  launcher.attach(rpc);
  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs', pick: 'research' });
  launcher.state.form.name = '';
  const seen: [string, boolean][] = [];
  const done = launcher.direct();
  await vi.waitFor(() => expect(launcher.state.suggestion).not.toBeNull());
  seen.push([launcher.state.form.name, launcher.state.suggestion !== null]);
  await done;
  expect(seen[0]![0]).not.toBe('');
  expect(launcher.problem()).toBeNull();
});

test('dismissing a ready proposal removes it, and a direct proposal has no dismiss', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const launcher = createLauncher();
  launcher.attach(rpc);
  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs', pick: 'research' });
  await launcher.direct();
  expect(launcher.state.proposal).toBeNull();
  expect(await launcher.dismiss()).toBe(false);
  launcher.back();
  expect(launcher.state.step).toBe('request');

  const id = await launcher.ask();
  const proposals = async () =>
    (await rpc.request('state.snapshot', {})).workspaces
      .flatMap((workspace) => workspace.sessions)
      .find((view) => view.id === SESSION)!.proposals;
  await vi.waitFor(async () => expect((await proposals())[0]?.status).toBe('ready'));
  await launcher.open(SESSION, 'shop', {});
  await launcher.openProposal(SESSION, 'shop', (await proposals())[0]!);
  expect(launcher.state.proposal).toBe(id);
  expect(await launcher.dismiss()).toBe(true);
  expect(await proposals()).toEqual([]);
});

const OTHER = 'another-session';

// A server that holds the answer to what is sent until released.
async function slowLauncher() {
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const request = (async (...[method, params]: Parameters<typeof rpc.request>) => {
    if (method === 'launch.request' || method === 'agent.create') await held;
    return rpc.request(method, params);
  }) as typeof rpc.request;
  const launcher = createLauncher();
  launcher.attach({ ...rpc, request });
  return { launcher, release: () => release() };
}

test.each([
  ['the same session', SESSION],
  ['another session', OTHER],
])('a late answer leaves the window reopened on %s', async (_, session) => {
  const { launcher, release } = await slowLauncher();
  await launcher.open(SESSION, 'shop');
  launcher.state.form.task = 'Audit the TTLs';
  const sent = launcher.ask();
  launcher.close();
  await launcher.open(session, 'shop');
  launcher.state.form.task = 'Then the keys';
  release();
  expect(await sent).toBeGreaterThan(0);
  expect([launcher.state.session, launcher.state.form.task]).toEqual([session, 'Then the keys']);
  launcher.close();
  await launcher.open(session, 'shop');
  expect(launcher.state.form.task).toBe('Then the keys');
});

test('a late answer clears the sent instruction still shown in a reopened window', async () => {
  const { launcher, release } = await slowLauncher();
  await launcher.open(SESSION, 'shop');
  launcher.state.form.task = 'Audit the TTLs';
  const sent = launcher.ask();
  launcher.close();
  await launcher.open(SESSION, 'shop');
  release();
  await sent;
  expect([launcher.state.session, launcher.state.form.task]).toEqual([SESSION, '']);
});

test('a late launch leaves the window reopened since', async () => {
  const { launcher, release } = await slowLauncher();
  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs', pick: 'research' });
  await launcher.direct();
  const sent = launcher.launch();
  await vi.waitFor(() => expect(launcher.state.busy).toBe(true));
  launcher.close();
  await launcher.open(OTHER, 'shop');
  release();
  expect(await sent).not.toBeNull();
  expect(launcher.state.session).toBe(OTHER);
});

test.each(['launch', 'dismiss'] as const)(
  'the texts changed on a proposal are kept until %s',
  async (end) => {
    const [client, server] = memoryTransportPair();
    serveMock(server, undefined, 1);
    const rpc = createClient(client);
    await handshake(rpc, { name: 'test' });
    const launcher = createLauncher();
    launcher.attach(rpc);
    await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs', pick: 'research' });
    const id = await launcher.ask();
    const ready = async () =>
      (await rpc.request('state.snapshot', {})).workspaces
        .flatMap((workspace) => workspace.sessions)
        .find((view) => view.id === SESSION)!.proposals[0];
    await vi.waitFor(async () => expect((await ready())?.status).toBe('ready'));
    const proposal = (await ready())!;
    expect(proposal.id).toBe(id);
    const reopen = () => launcher.openProposal(SESSION, 'shop', proposal);

    await reopen();
    const prepared = [launcher.state.form.task, launcher.state.form.mission];
    launcher.setTask('Audit the TTLs and the keys');
    launcher.setMission('Only read');
    launcher.close();
    await reopen();
    expect([launcher.state.form.task, launcher.state.form.mission]).toEqual([
      'Audit the TTLs and the keys',
      'Only read',
    ]);

    if (end === 'launch') expect(await launcher.launch()).not.toBeNull();
    else expect(await launcher.dismiss()).toBe(true);
    await reopen();
    expect([launcher.state.form.task, launcher.state.form.mission]).toEqual(prepared);
  },
);

test.each(['ask', 'launch'] as const)(
  'a kept instruction edited and then sent by %s is cleared',
  async (end) => {
    const [client, server] = memoryTransportPair();
    serveMock(server, undefined, 1);
    const rpc = createClient(client);
    await handshake(rpc, { name: 'test' });
    const launcher = createLauncher();
    launcher.attach(rpc);
    const reopen = () => launcher.open(SESSION, 'shop', { pick: 'research' });

    await reopen();
    launcher.state.form.task = 'old draft';
    launcher.close();
    await reopen();
    expect(launcher.state.form.task).toBe('old draft');
    launcher.state.form.task = 'old draft, finished';
    if (end === 'ask') {
      expect(await launcher.ask()).toBeGreaterThan(0);
    } else {
      await launcher.direct();
      expect(await launcher.launch()).not.toBeNull();
    }
    await reopen();
    expect(launcher.state.form.task).toBe('');
  },
);

test('a suggestion the server refuses keeps its reason when launching', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const launcher = createLauncher();
  launcher.attach(rpc);
  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs', pick: 'research' });
  const reason = 'preset study: study.md: unknown key modle';
  vi.spyOn(rpc, 'request').mockRejectedValue(new Error(reason));

  expect(await launcher.launch()).toBeNull();
  expect(launcher.state.error).toBe(reason);
});

test('a preset proposal is edited and launched with its preset, the mode left to it', async () => {
  const request = vi.fn((method: string) => {
    if (method === 'kinds.list') return Promise.resolve({ kinds: [] });
    if (method === 'agent.create') return Promise.resolve({});
    return Promise.resolve({ mode: 'cold', mission: null, repos: [], problems: [] });
  });
  const launcher = createLauncher();
  launcher.attach({ request } as unknown as Client);
  await launcher.openProposal(SESSION, 'shop', {
    id: 3,
    status: 'ready',
    request: { instruction: 'Add CSV export' },
    label: 'Add CSV export',
    fields: { name: 'csv', task: 'CSV', preset: 'study', mission: 'Add CSV export' },
    problem: null,
    createdAt: '2026-12-24T10:00:00.000Z',
  });
  expect(request).toHaveBeenCalledWith(
    'launch.suggest',
    expect.objectContaining({ preset: 'study' }),
  );

  launcher.state.form.model = 'opus';
  await launcher.launch();
  const created = request.mock.calls.find((call) => call[0] === 'agent.create') as unknown[];
  expect(created[1]).toMatchObject({ proposal: 3, preset: 'study', model: 'opus' });
  expect(created[1]).not.toHaveProperty('mode');
  expect(created[1]).not.toHaveProperty('kind');
});

test('a direct launch whose mission was edited sends the mission, never the instruction', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const request = vi.spyOn(rpc, 'request');
  const launcher = createLauncher();
  launcher.attach(rpc);
  await launcher.open(SESSION, 'shop', {
    task: 'Audit the TTLs. Commit at the end.',
    pick: 'research',
  });
  launcher.state.form.mode = 'cold';
  await launcher.direct();
  launcher.setMission('Audit the TTLs.');
  await launcher.launch();

  const [, sent] = request.mock.calls.find((call) => call[0] === 'agent.create')!;
  expect(sent).toMatchObject({ mission: 'Audit the TTLs.', typed: 'Audit the TTLs.' });
});

test('a harness that cannot be taken is greyed with why, and a launch on it is refused', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1, { second: 'offline' });
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const launcher = createLauncher();
  launcher.attach(rpc);
  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs', pick: 'research' });
  await launcher.direct();
  launcher.state.editing = true;
  const render = () =>
    renderToString(createSSRApp(LaunchProposal, { desk, chat: createChat(), launcher }));
  const html = await render();
  expect(html).toMatch(/<option value="grok-build" disabled/);
  expect(html).toContain('no grok-build: no account is connected');

  launcher.state.form.harness = 'grok-build';
  expect(await launcher.launch()).toBeNull();
  expect(launcher.state.error).toContain('no account is connected');
  expect(launcher.state.suggestion?.models.map(({ id }) => id)).toEqual(['scripted-2']);
  expect(launcher.state.suggestion?.modelEfforts).toEqual(['high']);
});

test('a switch of harness drops only what the new one does not take', async () => {
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1);
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const launcher = createLauncher();
  launcher.attach(rpc);
  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs', pick: 'research' });
  await launcher.direct();
  const switchTo = async (harness: 'claude-code' | 'grok-build') => {
    launcher.state.form.harness = harness;
    launcher.setHarness();
    await vi.waitFor(() => expect(launcher.state.pending).toBe(false));
  };

  launcher.state.form.model = 'sonnet';
  await switchTo('claude-code');
  expect(launcher.state.form.model).toBe('sonnet');
  await switchTo('grok-build');
  expect(launcher.state.form.model).toBe('');
});

test('a prepared proposal says its destination and launches with it', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const [client, server] = memoryTransportPair();
  serveMock(server, undefined, 1, { destinations: true });
  const rpc = createClient(client);
  await handshake(rpc, { name: 'test' });
  const request = vi.spyOn(rpc, 'request');
  const launcher = createLauncher();
  launcher.attach(rpc);

  await launcher.open(SESSION, 'shop', { task: 'Audit the TTLs', pick: 'research' });
  await launcher.ask();
  const proposals = async () =>
    (await rpc.request('state.snapshot', {})).workspaces
      .flatMap((workspace) => workspace.sessions)
      .find((view) => view.id === SESSION)!.proposals;
  await vi.waitFor(async () => expect((await proposals())[0]?.status).toBe('ready'), {
    timeout: 5000,
  });
  await launcher.openProposal(SESSION, 'shop', (await proposals())[0]!);

  const view = (await rpc.request('state.snapshot', {})).workspaces
    .flatMap((workspace) => workspace.sessions)
    .find((one) => one.id === SESSION)!;
  const waiting = view.pending.find((item) => item.type === 'proposal')!;
  expect(waiting.options[0]).toMatchObject({ label: 'Launch', recommended: true });
  const card = await renderToString(
    createSSRApp(ItemDock, {
      desk,
      chat: createChat(),
      series: createSeries({
        desk,
        chat: createChat(),
        items: () => view.pending,
        entries: () => view.entries ?? [],
      }),
      session: SESSION,
      item: waiting,
    }),
  );
  expect(card).toContain('data-testid="option-launch"');
  expect(card).toContain('data-testid="item-destination"');
  expect(card).toContain('from develop · in shop-api, shop-web');

  const html = await renderToString(
    createSSRApp(LaunchProposal, { desk, chat: createChat(), launcher }),
  );
  desk.stop();
  expect(html).toContain('data-testid="launch-destination"');
  expect(html).toContain('from develop · in shop-api, shop-web');
  await launcher.launch();
  expect(request).toHaveBeenCalledWith(
    'agent.create',
    expect.objectContaining({
      destination: {
        name: 'feature/audit-of-the-product-cache-expiry-times',
        from: 'develop',
        repos: ['shop-api', 'shop-web'],
      },
    }),
  );
});
