import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { registerInterface } from '@rucher/core';
import { claudeCode } from '@rucher/harness-claude-code';
import { connectOrSpawn } from '@rucher/protocol/node';
import { type RunningServer, startServer } from '@rucher/server';
import { scriptedHarness, scriptedHistory, type Transcripts } from '../dev/harness.ts';
import { REPOS, seed, seedServerSession, specPath, WORKSPACE } from '../dev/seed.ts';
import { createLauncher } from '../src/launch/store.ts';
import type { Client } from '@rucher/protocol';
import { permissionAnswers } from '../src/desk/permission.ts';
import { createSeries } from '../src/item/store.ts';
import { createReport } from '../src/report/store.ts';

registerInterface(claudeCode);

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

async function until<T>(read: () => Promise<T>, check: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = await read();
    if (check(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out');
}

async function seeded(config?: object): Promise<{ client: Client; sessions: Map<string, string> }> {
  const { root, env } = home();
  seed(env, root);
  if (config) {
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(join(root, 'config', 'config.json'), JSON.stringify(config));
  }
  server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => scriptedHarness(),
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    idleMinutes: 0,
  });
  await seedServerSession(env, server.socketPath, root);
  const client = await connectOrSpawn({ socketPath: server.socketPath, clientInfo: { name: 't' } });
  const { sessions } = await client.request('session.list', {});
  return {
    client,
    sessions: new Map(sessions.map((session) => [session.name ?? '', session.id])),
  };
}

test('the seeded dev server serves its agents and the pending permissions', async () => {
  const { client, sessions } = await seeded();
  const snapshot = await until(
    () => client.request('state.snapshot', {}),
    (state) => state.runners.filter((runner) => runner.permissions.length > 0).length === 3,
  );
  await closed(client);
  const agents = snapshot.workspaces[0]!.sessions.flatMap((view) => view.agents);
  expect([...sessions.keys()].sort(byText)).toEqual(['checkout', 'deps', 'store']);
  expect(
    agents.map((agent) => [agent.name, agent.status]).sort((a, b) => byText(a[0]!, b[0]!)),
  ).toEqual([
    ['audit', 'running'],
    ['cache-check', 'review'],
    ['cache-keys', 'answer'],
    ['cache-lib', 'running'],
    ['idempotency', 'apply'],
    ['ledger', 'blocked'],
    ['pool-size', 'review'],
    ['redis-client', 'apply'],
    ['redis-ping', 'blocked'],
    ['retry-policy', 'answer'],
    ['webhooks', 'running'],
  ]);
  const asked = snapshot.runners
    .filter((runner) => runner.permissions.length > 0)
    .map((runner) => [
      runner.session === sessions.get('deps') ? 'deps' : 'store',
      runner.agent,
      runner.permissions[0]!.tool,
      runner.permissions[0]!.line,
    ])
    .sort((a, b) => byText(a.join(), b.join()));
  expect(asked).toEqual([
    ['deps', null, 'Bash', 'runs `pnpm add ioredis`'],
    ['deps', 'audit', 'Bash', 'runs `pnpm audit`'],
    ['store', null, 'AskUserQuestion', 'uses AskUserQuestion'],
  ]);
});

test('a series answers one item after the other through the server', async () => {
  // Else what the session's jobs hand in is its own to settle.
  const { client, sessions } = await seeded({
    autonomy: { gestures: { question: 'human', triage: 'human' } },
  });
  const session = sessions.get('deps')!;
  await client.request('state.subscribe', {});
  let items = (await client.request('pending.list', { session })).items;
  const refresh = async () => {
    items = (await client.request('pending.list', { session })).items;
  };
  const kept: string[] = [];
  const series = createSeries({
    desk: {
      request: client.request.bind(client) as never,
      refresh,
    },
    chat: { keepUnsent: async (_, content) => void kept.push(content.text) },
    items: () => items,
    now: () => 0,
  });
  series.open(session);
  const types: string[] = [];
  while ((series.state.item?.id ?? null) && types.length < 4) {
    const item = items.find((one) => one.id === (series.state.item?.id ?? null))!;
    types.push(item.type);
    const option = item.options.find((one) => one.ask.length === 0 && one.role !== 'discuss')!;
    await series.reply({ option: option.id });
    expect(series.state.error).toBeNull();
    series.state.armedAt = 0;
  }
  expect(types.slice(0, 2)).toEqual(['permission', 'permission']);
  expect(types).toHaveLength(4);
  expect(kept).toEqual([]);

  const next = (series.state.item?.id ?? null)!;
  series.write(next, 'typed, then answered elsewhere');
  await client.request('pending.reply', {
    session,
    item: next,
    option: items.find((one) => one.id === next)!.options[0]!.id,
  });
  await series.reply({ text: 'typed, then answered elsewhere' });
  expect([series.state.item?.id, series.state.frozen]).toEqual([next, 'gone']);
  series.skip();
  expect(kept).toEqual(['typed, then answered elsewhere']);
  expect(series.state.item?.id ?? null).not.toBe(next);
  await closed(client);
});

test("the main's AskUserQuestion takes its answers through permission.resolve", async () => {
  const { client, sessions } = await seeded();
  const session = sessions.get('store')!;
  const replied = new Promise<string>((resolve) =>
    client.on('chat.message', (event) => {
      if (event.session === session) resolve(event.text);
    }),
  );
  await client.request('state.subscribe', {});
  const snapshot = await until(
    () => client.request('state.snapshot', {}),
    (state) => state.runners.some((runner) => runner.session === session && runner.permissions[0]),
  );
  const permission = snapshot.runners.find((runner) => runner.session === session)!.permissions[0]!;
  const questions = permission.question!.questions;
  expect(questions.map((one) => one.multiSelect)).toEqual([true, false]);
  const answers = permissionAnswers(questions, { 0: ['Redis'], 1: ['Memory'] }, {})!;
  expect(answers).toEqual({ 0: ['Redis'], 1: 'Memory' });
  await client.request('permission.resolve', { id: permission.id, decision: 'allow', answers });
  expect(await replied).toBe('You chose Redis, Memory.');
  await closed(client);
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
  for (const event of [
    'chat.reasoning',
    'chat.tool',
    'chat.delta',
    'chat.message',
    'context',
  ] as const) {
    client.on(event, (payload) => {
      const detail = 'status' in payload ? `${payload.name}:${payload.status}` : '';
      events.push(`${event}${detail ? ` ${detail}` : ''}`);
    });
  }
  const done = new Promise<void>((resolve) => client.on('context', () => resolve()));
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
    'chat.message',
    'chat.reasoning',
    'chat.tool Read:started',
    'chat.tool Read:done',
    'chat.tool Grep:started',
    'chat.tool Grep:done',
    'chat.reasoning',
    'chat.tool Bash:started',
    'chat.tool Bash:failed',
    'chat.tool Edit:started',
    'chat.tool Edit:done',
    'chat.tool Bash:started',
    'chat.tool Bash:done',
    'chat.message',
    'context',
  ]);
  expect(events.filter((event) => event === 'chat.delta').length).toBeGreaterThan(1);
  const { messages } = await client.request('chat.history', { session: session.id });
  expect(messages.filter((message) => message.text).map((message) => message.role)).toEqual([
    'user',
    'assistant',
  ]);
  expect(messages.filter((message) => message.reasoning)).toHaveLength(2);
  expect(messages.flatMap((message) => message.tools ?? []).map((tool) => tool.status)).toEqual([
    'done',
    'done',
    'failed',
    'done',
    'done',
  ]);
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
    if (event.agent !== 'cache-lib' || event.role === 'user') return;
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
  // Job lines stand among the messages of a history.
  const asked = main.find((message) => message.text.startsWith('ask '));
  expect(asked?.context?.join('\n')).toContain('cache-lib');

  const answered = replied();
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name: 'cache-lib' },
    text: 'which one?',
  });
  await answered;
  expect(replies[1]).toBe('echo: which one?');
  const thread = (await client.request('chat.history', { session, agent: 'cache-lib' })).messages;
  expect(thread.filter((message) => message.text).map((message) => message.role)).toEqual([
    'user',
    'assistant',
    'user',
    'assistant',
  ]);
  await closed(client);
});

test('the launch proposal starts a cold worktree agent on the seeded server', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rucher-gui-test-'));
  const env = { RUCHER_HOME: root, HOME: root, CLAUDE_CONFIG_DIR: join(root, 'claude') };
  seed(env, root);
  server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => scriptedHarness(),
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    idleMinutes: 0,
  });
  await seedServerSession(env, server.socketPath, root);
  const client = await connectOrSpawn({ socketPath: server.socketPath, clientInfo: { name: 't' } });
  const { sessions } = await client.request('session.list', {});
  const session = sessions.find((item) => item.name === 'deps')!.id;
  const { references } = await client.request('ref.list', { session });
  expect(references.map((reference) => [reference.path, reference.title])).toEqual([
    [specPath(root), 'Cache design'],
  ]);

  const launcher = createLauncher();
  launcher.attach(client);
  await launcher.open(session, WORKSPACE, { task: 'Add a Redis cache', pick: 'implement' });
  await launcher.direct();
  const { state } = launcher;
  expect(state.form.name).toBe(state.suggestion!.name);
  expect(state.suggestion).toMatchObject({ mode: 'cold', repos: REPOS });
  expect(state.suggestion!.forkUnavailable).toMatch(/cannot fork/);
  expect(launcher.problem()).toMatch(/name the repo/);
  state.form.repo = 'shop-web';
  const chain = state.suggestion!.chains.find((item) => item.label === 'implement → review')!;
  state.form.then = chain.then;
  launcher.changed();
  await vi.waitFor(() => expect(state.pending).toBe(false));
  expect(state.suggestion).toMatchObject({ kind: 'implement', stepIndex: 0 });
  expect(state.suggestion!.chain).toBe('implement-review');
  const result = await launcher.launch();
  expect(state.error).toBeNull();
  expect(result).toMatchObject({
    mode: 'cold',
    agent: { name: state.form.name, kind: 'implement' },
    step: { index: 0 },
  });
  const { agents } = await client.request('agent.list', { session });
  // Seeded agents can share a started_at second, so their order is not fixed.
  expect(agents.map((agent) => agent.name).sort()).toEqual(
    [
      'cache-lib',
      'cache-keys',
      'redis-client',
      'pool-size',
      'redis-ping',
      'cache-check',
      'audit',
      state.form.name,
    ].sort(),
  );
  await new Promise<void>((resolve) => {
    client.onClose(() => resolve());
    client.close();
  });
});

test('the report card reads a summary with its options, and agent.next carries them out', async () => {
  const { client, sessions } = await seeded();
  const session = sessions.get('deps')!;
  const report = createReport({
    request: client.request.bind(client) as never,
    refresh: () => Promise.resolve(),
  });
  const pool = (await report.load(session, 'pool-size'))!;
  expect(pool.then).toEqual(['promote implement', 'inject', 'promote plan']);
  expect(pool.options.map((option) => [option.label, option.recommended])).toEqual([
    ['Implement next', true],
    ['Inject', false],
    ['Inject and summarize', false],
    ['Plan next', false],
    ['Close', false],
    ['Later', false],
    ['Later, after cache-lib', false],
    ['Later, after audit', false],
  ]);
  const inject = pool.options.find((option) => option.type === 'inject')!;
  const injected = await report.next(session, 'pool-size', inject);
  expect(injected.done).toBe('pool-size injected (1 line).');
  const { agents } = await client.request('agent.list', { session });
  expect(agents.map((agent) => agent.name)).not.toContain('pool-size');

  const blocked = (await report.load(session, 'redis-ping'))!;
  expect(blocked.blocked).toEqual(['Tried `redis-cli ping`: connection refused.']);
  expect(blocked.options.map((option) => option.type).slice(0, 3)).toEqual([
    'resume',
    'close',
    'later',
  ]);
  const resumed = await report.next(session, 'redis-ping', blocked.options[0]!);
  expect(resumed.done).toBe('redis-ping resumes.');

  const apply = (await report.load(session, 'redis-client'))!;
  // cache-check, still open, reviews it: apply waits for the triage.
  expect(apply.agent.awaiting).toBe('cache-check');
  expect(apply.options.map((option) => option.type)).not.toContain('apply');
  const later = await report.next(session, 'redis-client', {
    type: 'later',
    label: 'Later',
    recommended: false,
  });
  expect(later.done).toBe('redis-client put off.');

  const questions = (await report.load(session, 'cache-keys'))!;
  const answer = questions.options.find((option) => option.type === 'answer')!;
  expect((await report.next(session, 'cache-keys', answer)).open).toBe('questions');
  const dropped = await client.request('agent.close', {
    session,
    agent: 'redis-client',
    reason: 'dropped',
  });
  expect(dropped.agent.status).toBe('closed');
  await closed(client);
});

test('what the supervisor clears on a proposal does not come back at launch', async () => {
  const { client, sessions } = await seeded();
  const session = sessions.get('deps')!;
  const repo = 'shop-web';
  const propose = async (name: string, fields: Record<string, unknown>) => {
    const { proposal } = await client.request('launch.request', { session, instruction: name });
    const prepared = await client.request('launch.prepare', {
      session,
      proposal,
      name,
      task: name,
      mode: 'cold',
      mission: name,
      kind: 'research',
      ...fields,
    });
    return prepared.proposal;
  };
  const launcher = createLauncher();
  launcher.attach(client);
  const { form } = launcher.state;

  const { chains, models } = await client.request('launch.suggest', {
    session,
    kind: 'implement',
    mode: 'cold',
    repo,
  });
  await launcher.openProposal(
    session,
    WORKSPACE,
    await propose('cleared', {
      kind: 'implement',
      task: 'Stored label',
      repo,
      then: chains[0]!.then,
      model: models[0]!.id,
      attachments: [{ type: 'deliverable', agent: 'pool-size', section: 'report' }],
    }),
  );
  Object.assign(form, { then: null, model: '', attachments: [] });
  launcher.setLabel('');
  launcher.changed();
  const launched = await launcher.launch();
  expect(launcher.state.error).toBeNull();
  const { attachments, task } = await client.request('agent.context', {
    session,
    agent: 'cleared',
  });

  await launcher.openProposal(
    session,
    WORKSPACE,
    await propose('aimed', { kind: 'review', target: 'main' }),
  );
  form.target = null;
  launcher.changed();
  const refused = await launcher.launch();
  const problem = launcher.state.error;
  await closed(client);

  // A kind takes a target or none at all, so clearing one stops the launch.
  expect(refused).toBeNull();
  expect(problem).toMatch(/needs a target/);
  expect({
    task,
    then: launched!.agent.step,
    model: launched!.agent.model,
    attachments: attachments.map((attachment) => attachment.type),
  }).toEqual({ task: 'cleared', then: null, model: null, attachments: ['reference'] });
});

async function withProposal() {
  const { root, env } = home();
  seed(env, root);
  server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => scriptedHarness({ script: () => undefined }),
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    idleMinutes: 0,
  });
  await seedServerSession(env, server.socketPath, root);
  const client = await connectOrSpawn({ socketPath: server.socketPath, clientInfo: { name: 't' } });
  const { sessions } = await client.request('session.list', {});
  const session = sessions.find((item) => item.name === 'deps')!.id;
  const { proposal } = await client.request('launch.request', { session, instruction: 'Audit' });
  const prepare = async (fields: Record<string, unknown>) =>
    (
      await client.request('launch.prepare', {
        session,
        proposal,
        name: 'audit-ttls',
        task: 'Audit the TTLs',
        kind: 'research',
        mode: 'cold',
        mission: 'ORIGINAL text',
        ...fields,
      })
    ).proposal;
  const launcher = createLauncher();
  launcher.attach(client);
  const launchedMission = async () =>
    (await client.request('agent.context', { session, agent: 'audit-ttls' })).mission;
  return { client, session, prepare, launcher, launchedMission };
}

test('an edited mission goes with the launch after a switch to fork', async () => {
  const { client, session, prepare, launcher, launchedMission } = await withProposal();
  await client.request('chat.send', { session, target: { to: 'main' }, text: 'hello' });
  await vi.waitFor(async () => {
    const { forkUnavailable } = await client.request('launch.suggest', {
      session,
      kind: 'research',
    });
    expect(forkUnavailable).toBeNull();
  });
  await launcher.openProposal(session, WORKSPACE, await prepare({}));
  launcher.setMission('EDITED text');
  launcher.state.form.mode = 'fork';
  launcher.changed();
  const result = await launcher.launch();
  expect(launcher.state.error).toBeNull();
  expect(result?.mode).toBe('fork');
  expect(await launchedMission()).toBe('EDITED text');
  await closed(client);
});

test('a proposal the session changed is shown again, under the edits, and not launched', async () => {
  const { client, session, prepare, launcher, launchedMission } = await withProposal();
  const first = await prepare({ why: 'old why', budget: { tokens: 600_000 } });
  await launcher.openProposal(session, WORKSPACE, first);
  const { state } = launcher;
  launcher.setMission('EDITED text');
  await prepare({ why: 'NEW why', budget: { tokens: 5_000_000 }, effort: undefined });

  const refused = launcher.launch();
  await vi.waitFor(() => expect(state.brief[0]?.text).toBe('NEW why'), { interval: 1 });
  expect(state.busy).toBe(true);
  expect(await launcher.launch()).toBeNull();
  expect(await refused).toBeNull();
  expect(state.busy).toBe(false);
  expect(state.error).toMatch(/session changed launch proposal/);
  expect(state.brief.map((row) => row.text)).toEqual(['NEW why', '5.0M tokens']);
  expect(state.form.mission).toBe('EDITED text');
  expect(state.session).toBe(session);
  expect(
    (await client.request('agent.list', { session })).agents.map((one) => one.name),
  ).not.toContain('audit-ttls');

  expect(await launcher.launch()).not.toBeNull();
  expect(await launchedMission()).toBe('EDITED text');
  await closed(client);
});
