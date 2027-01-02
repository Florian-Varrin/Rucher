import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  agentFence,
  type Carnet,
  createWorkspace,
  dataSuffix,
  type Decider,
  eventUsage,
  guardServerCall,
  openCarnetStore,
  prepareServerNew,
  globalConfigPath,
} from '@rucher/core';
import { claudeProjectFolder } from '@rucher/harness-claude-code';
import type { Client, ContextGauge, EventName, EventPayload } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { createMachineMonitor, PROCESS_MARK, rucherPaths } from '@rucher/system';
import { type MainChannel, startServer } from '../src/index.ts';
import { hooks } from '../src/run.ts';
import type { RunnerInput } from '@rucher/protocol';
import { fakeHarness, type FakeRunner } from './fake-harness.ts';
import { roomy, toggled } from './roomy.ts';
import { until } from './until.ts';
import { LONG } from '../../system/tests/patience.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function home() {
  const root = mkdtempSync(join(tmpdir(), 'rucher-agents-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      stdio: 'ignore',
    });
  git('init', '-q', '-b', 'develop');
  writeFileSync(join(repo, 'README.md'), 'shop\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  createWorkspace('shop', { repos: [repo], env });
  return { root, env };
}

async function serve(
  root: string,
  env: NodeJS.ProcessEnv,
  compactTimeoutMs?: number,
  idleAgent?: { quietMs: number; busyMs: number },
  decider: Decider = roomy,
  live?: FakeRunner['live'],
) {
  const harness = fakeHarness();
  if (live) harness.live = live;
  let channel!: MainChannel;
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: (_store, main) => {
      channel = main;
      return harness;
    },
    history: (ref: string, cwd: string) =>
      Promise.resolve({
        messages: [{ id: 'm1', role: 'user' as const, text: `${ref} in ${cwd}`, context: [] }],
        start: 0,
        total: 1,
      }),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    decider,
    closeTimeoutMs: 1_000,
    ...(compactTimeoutMs ? { compactTimeoutMs } : {}),
    aliveMs: 30,
    resumeCut: false,
    ...(idleAgent ? { idleAgent } : {}),
    machine: createMachineMonitor({ sysRoot: join(root, 'no-sys') }),
    // In memory: a line logged as a client leaves must not land in a removed folder.
    log: { path: join(root, 'server.log'), write: () => undefined },
  });
  cleanups.unshift(() => server.stop());
  return { harness, server, channel };
}

async function boot(
  extra: (root: string) => NodeJS.ProcessEnv = () => ({}),
  compactTimeoutMs?: number,
  idleAgent?: { quietMs: number; busyMs: number },
  decider?: Decider,
) {
  const { root, env } = home();
  Object.assign(env, extra(root));
  const { harness, server, channel } = await serve(root, env, compactTimeoutMs, idleAgent, decider);
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const report = (name: string, body = '## For the main\n\n- done\n') => {
    const path = join(root, `${name}.md`);
    writeFileSync(path, body);
    return path;
  };
  const main = harness.runners[0]!;
  return { env, root, server, channel, harness, client, session, main, report };
}

function next<E extends EventName>(
  client: Client,
  event: E,
  match: (payload: EventPayload<E>) => boolean = () => true,
): Promise<EventPayload<E>> {
  return new Promise((resolve) => {
    const off = client.on(event, (payload) => {
      if (!match(payload)) return;
      off();
      resolve(payload);
    });
  });
}

const call = (tool: string, args: Record<string, unknown>) =>
  `call ${tool} ${JSON.stringify(args)}`;

function runnerOf(harness: ReturnType<typeof fakeHarness>, agent: number): FakeRunner | undefined {
  return harness.runners.findLast((runner) => runner.opts.agent?.id === agent);
}

test('a resume, which sends no brief, notes no spec piece as read', async () => {
  const { client, session, harness, report, env, root } = await boot();
  const folder = join(root, 'specs');
  mkdirSync(folder);
  const write = (name: string, text: string) => writeFileSync(join(folder, name), text);
  write('cart.md', '# Cart\n\n## 1 Rules\nOld rules.\n');
  write(
    'rucher-index.yaml',
    'version: 1\nentries:\n  - path: cart.md\n    description: "Cart"\n    type: feature\n',
  );
  const specs = <T>(run: (carnet: Carnet) => T): T => {
    const store = openCarnetStore({ env });
    try {
      return run(store.workspace('shop'));
    } finally {
      store.close();
    }
  };
  specs((carnet) => carnet.specs.add(session.id, { path: folder }));
  const stale = () =>
    specs((carnet) => carnet.specs.stale(session.id, { agent: 'look' }).map((read) => read.ref));

  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
    attachments: [{ type: 'doc', path: 'cart#1' }],
  });
  const first = runnerOf(harness, agent.id)!;
  await until(() => first.sent.length > 0, 'the brief');
  expect(first.sent[0]!.text).toContain('Old rules.');
  const done = next(client, 'agent.done');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: call('agent_done', { name: 'look', report_path: report('look'), has_questions: true }),
  });
  await done;
  await until(() => first.closed, 'the runner to close');
  expect(stale()).toEqual([]);

  write('cart.md', '# Cart\n\n## 1 Rules\nNew rules.\n');
  await client.request('agent.modify', { session: session.id, agent: 'look', text: 'Go on' });
  expect(runnerOf(harness, agent.id)!.resumed).toBe(first.id);
  expect(stale()).toEqual(['cart#1']);
});

test('a cold agent from a client starts with its brief, ends with agent_done, and its runner closes', async () => {
  const { client, session, harness, report } = await boot();
  const created = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Find where carts expire',
    kind: 'research',
    mode: 'cold',
    mission: 'Find where carts expire.',
    effort: 'high',
  });
  expect(created).toMatchObject({ mode: 'cold', harness: 'claude-code', effort: 'high' });
  const id = created.agent.id;
  const runner = runnerOf(harness, id)!;
  expect(runner.forkedFrom).toBeUndefined();
  expect(runner.opts).toMatchObject({
    agent: { session: session.id, id },
    access: 'read-only',
    effort: 'high',
  });
  expect(runner.opts.mcp.token).not.toBe(harness.runners[0]!.opts.mcp.token);
  expect(runner.sent[0]?.text).toContain('Find where carts expire.');
  await until(() => runner.sent.length === 1, 'the brief');
  const { runners } = await client.request('state.snapshot', { workspace: 'shop' });
  expect(runners).toContainEqual(expect.objectContaining({ session: session.id, agent: 'look' }));

  const done = next(client, 'agent.done');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: call('agent_done', { name: 'look', report_path: report('look') }),
  });
  expect(await done).toMatchObject({ session: session.id, agent: 'look', status: 'review' });
  await until(() => runner.closed, 'the runner to close');
  const { runners: after } = await client.request('state.snapshot', { workspace: 'shop' });
  expect(after.some((info) => info.agent === 'look')).toBe(false);
});

test('done and hide are refused while an agent of a session whose main is gone runs or asks', async () => {
  const { client, session, harness, main } = await boot();
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Find where carts expire',
    kind: 'research',
    mode: 'cold',
    mission: 'Find where carts expire.',
  });
  const runner = runnerOf(harness, agent.id)!;
  await until(() => runner.sent.length === 1, 'the brief');
  await main.close();
  const listed = async () => {
    const { sessions } = await client.request('session.list', { workspace: 'shop' });
    return sessions.find((entry) => entry.id === session.id)!;
  };
  const refused = async (activity: 'running' | 'waiting', doneBlocked: string) => {
    const can = { done: false, hide: false, doneBlocked };
    expect(await listed()).toMatchObject({ activity, can });
    const snapshot = await client.request('state.snapshot', { workspace: 'shop' });
    expect(snapshot.workspaces[0]!.sessions[0]).toMatchObject({
      activity,
      can,
    });
    for (const method of ['session.done', 'session.hide'] as const) {
      await expect(client.request(method, { session: session.id })).rejects.toMatchObject({
        data: { code: 'SESSION_NOT_IDLE' },
      });
    }
  };
  await until(() => main.closed, 'the main to close');
  expect((await listed()).attachedTo).toBeNull();
  await refused('running', '1 agent has not finished');
  runner.report({ type: 'activity', activity: 'working' });
  await refused('running', '1 agent is working');

  const asked = next(client, 'permission.requested');
  await runner.send({ text: 'ask ls' });
  await asked;
  await refused('waiting', '1 agent is waiting on you');
});

test('a fork waiting for the turn of the main to end is not told as working', async () => {
  const { client, session, main } = await boot();
  main.holding = true;
  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'wait' });
  await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Find where carts expire',
    kind: 'research',
    mode: 'fork',
  });
  const { sessions } = await client.request('session.list', { workspace: 'shop' });
  expect(sessions.find((entry) => entry.id === session.id)!.can.doneBlocked).toBe(
    'the session is working',
  );
});

test('an agent started in a held, hidden session makes it recent again', async () => {
  const { client, session, report } = await boot();
  await client.request('session.done', { session: session.id });
  await client.request('session.hide', { session: session.id });
  await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Find where carts expire',
    kind: 'research',
    mode: 'cold',
    mission: 'Find where carts expire.',
  });
  const done = next(client, 'agent.done');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: call('agent_done', { name: 'look', report_path: report('look') }),
  });
  await done;
  await client.request('agent.close', { session: session.id, agent: 'look' });
  const { sessions } = await client.request('session.list', { workspace: 'shop' });
  expect(sessions.find((entry) => entry.id === session.id)).toMatchObject({
    activity: 'idle',
    age: 'recent',
  });
});

const GAUGE = { tokens: 300_000, compactAt: 367_000, window: 400_000, autoCompact: true };

test("the main's gauge reaches clients, the snapshot and the launch proposal", async () => {
  const { client, session, main } = await boot();
  main.gauge = GAUGE;
  const context = next(client, 'context');
  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'hello' });
  expect(await context).toEqual({ session: session.id, ...GAUGE, compactSuggested: true });
  const { runners } = await client.request('state.snapshot', { workspace: 'shop' });
  expect(runners.find((info) => info.agent === null)?.context).toMatchObject({
    tokens: 300_000,
    compactSuggested: true,
  });
  expect(
    await client.request('launch.suggest', { session: session.id, kind: 'plan' }),
  ).toMatchObject({ mainContext: { tokens: 300_000, coldAbove: 180_000 }, suggestCold: true });
  main.gauge = { ...GAUGE, tokens: 200_000 };
  const lower = next(client, 'context');
  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'again' });
  expect(await lower).toMatchObject({ tokens: 200_000, compactSuggested: false });
});

test("an agent's gauge and usage reach its Resources line; compactAt goes to harnesses that set it", async () => {
  const { env, client, session, harness } = await boot();
  const config = rucherPaths(env).config;
  mkdirSync(config, { recursive: true });
  writeFileSync(
    join(config, 'config.json'),
    JSON.stringify({ context: { compactAt: '150k', compactAbove: '150k' } }),
  );
  const create = (name: string) =>
    client.request('agent.create', {
      session: session.id,
      name,
      task: 't',
      kind: 'research',
      mode: 'cold',
      mission: 'Look.',
    });
  const plain = await create('plain');
  expect(runnerOf(harness, plain.agent.id)!.opts).not.toHaveProperty('compactAt');
  harness.capabilities.setCompactAt = true;
  const { agent } = await create('look');
  const runner = runnerOf(harness, agent.id)!;
  expect(runner.opts.compactAt).toBe(150_000);
  runner.gauge = { ...GAUGE, tokens: 200_000 };
  const context = next(client, 'context', (payload) => payload.agent === 'look');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'go on',
  });
  expect(await context).toMatchObject({ tokens: 200_000, compactSuggested: true });
  const answer = next(
    client,
    'chat.message',
    (payload) => payload.agent === 'look' && payload.text.includes('Resources'),
  );
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: call('agent_update', { name: 'look', status: 'running' }),
  });
  expect((await answer).text).toContain(
    'Resources: tokens 4 · context 200k / 367k before compaction',
  );
});

test('a cold brief shows the context the agent starts with, and a progress call reads its runner mid-turn', async () => {
  const { client, session, harness } = await boot();
  harness.live = { context: { ...GAUGE, tokens: 14_000 }, turnTokens: 0 };
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const runner = runnerOf(harness, agent.id)!;
  expect(runner.sent[0]?.text).toContain('## Resources\n\ncontext 14k / 367k before compaction');
  runner.live = { context: { ...GAUGE, tokens: 40_000 }, turnTokens: 3_000 };
  const answer = next(
    client,
    'chat.message',
    (payload) => payload.agent === 'look' && payload.text.includes('Resources'),
  );
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: call('agent_update', { name: 'look', status: 'running' }),
  });
  expect((await answer).text).toContain(
    'Resources: tokens 3k · context 40k / 367k before compaction',
  );
});

test("a fork the main launches mid-turn starts from the main's conversation once the turn ends", async () => {
  const { client, session, harness, main } = await boot();
  const replied = next(client, 'chat.message', (payload) => payload.agent === undefined);
  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'hi' });
  await replied;
  const answered = next(
    client,
    'chat.message',
    (payload) => payload.agent === undefined && payload.text.includes('forks it'),
  );
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: call('agent_create', { name: 'ttl', task: 'Plan the ttl', kind: 'plan', fork: true }),
  });
  await answered;
  await until(() => harness.runners.length === 2, 'the fork');
  const fork = harness.runners[1]!;
  expect(fork.forkedFrom).toBe(main.id);
  expect(fork.opts.agent?.session).toBe(session.id);
  await until(() => fork.sent.length === 1, 'the launch line');
  expect(fork.sent[0]?.text).toContain('`agent_brief` with your name');
});

test('Modify resumes a waiting agent; @agent and @all reach agents; close stops the runner', async () => {
  const { client, session, harness, report } = await boot();
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const first = runnerOf(harness, agent.id)!;
  const done = next(client, 'agent.done');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: call('agent_done', { name: 'look', report_path: report('look'), has_questions: true }),
  });
  expect((await done).status).toBe('answer');
  await until(() => first.closed, 'the runner to close');

  const modified = await client.request('agent.modify', {
    session: session.id,
    agent: 'look',
    text: 'Look at the cron too',
  });
  expect(modified.agent.status).toBe('running');
  const resumed = runnerOf(harness, agent.id)!;
  expect(resumed).not.toBe(first);
  expect(resumed.resumed).toBe(first.id);
  expect(resumed.sent.map((input) => input.text)).toEqual(['Look at the cron too']);

  const echoed = next(
    client,
    'chat.message',
    (payload) => payload.agent === 'look' && payload.text.startsWith('echo'),
  );
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'all' },
    text: 'status?',
  });
  expect((await echoed).text).toBe('echo: status?');
  // Behind what the main was told of look: launched from a client, then waiting.
  expect(harness.runners[0]!.sent.at(-1)?.text).toMatch(/<\/rucher-context>\n\nstatus\?$/);

  const closed = await client.request('agent.close', { session: session.id, agent: 'look' });
  expect(closed.agent.status).toBe('closed');
  expect(resumed.closed).toBe(true);
  const history = await client.request('chat.history', { session: session.id, agent: 'look' });
  expect(history.messages[0]?.text).toContain(first.id);
});

test('an answer, a triage and a close from a client settle what the main last read', async () => {
  const { client, session, main, report } = await boot();
  const create = (name: string, kind: string, target?: string) =>
    client.request('agent.create', {
      session: session.id,
      name,
      task: name,
      kind,
      mode: 'cold',
      mission: `${name}.`,
      ...(target ? { target } : {}),
    });
  const finish = async (name: string, extra: Record<string, unknown>) => {
    const done = next(client, 'agent.done', (payload) => payload.agent === name);
    await client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name },
      text: call('agent_done', { name, report_path: report(name), ...extra }),
    });
    await done;
  };
  const toMain = async (text: string) => {
    await client.request('chat.send', { session: session.id, target: { to: 'main' }, text });
    return main.sent.at(-1)!.text;
  };
  await create('look', 'plan');
  await finish('look', {
    questions: [{ text: 'Keep the cron?', recommendation: 'Yes' }],
  });
  await create('check', 'review', 'main');
  await finish('check', {
    findings: [{ severity: 'to_fix', location: 'cart.ts:3', text: 'never expires' }],
  });
  expect(await toMain('hi')).toContain(
    'ended · answer · 1 question · waits on the human, whose question it is: record only an answer they give in this conversation',
  );

  await client.request('questions.answer', {
    session: session.id,
    agent: 'look',
    answers: [{ n: 1, answer: 'Yes' }],
  });
  await client.request('findings.decide', {
    session: session.id,
    agent: 'check',
    decisions: [{ n: 1, decision: 'ignored', reason: 'fine as is' }],
  });
  const settled = await toMain('next');
  expect(settled).toBe(
    [
      '<rucher-context>',
      'agent look 1 question answered by the human (test) · 1. Yes · next: review',
      'agent check triaged by the human (test) · 0 sent, 0 fixed, 1 ignored, closed',
      '</rucher-context>',
      '',
      'next',
    ].join('\n'),
  );

  await client.request('agent.close', { session: session.id, agent: 'look', reason: 'merged' });
  expect(await toMain('then')).toContain('agent look closed by the human (test): merged');
});

test('findings sent back wake their target with the list, and close the review', async () => {
  const { client, session, harness, report } = await boot();
  const finish = async (name: string, extra: Record<string, unknown> = {}) => {
    const done = next(client, 'agent.done', (payload) => payload.agent === name);
    await client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name },
      text: call('agent_done', { name, report_path: report(name), ...extra }),
    });
    await done;
  };
  const target = await client.request('agent.create', {
    session: session.id,
    name: 'cache',
    task: 't',
    kind: 'implement',
    mode: 'cold',
    mission: 'Cache carts.',
  });
  expect(runnerOf(harness, target.agent.id)!.opts.access).toBe('isolated');
  await finish('cache');
  await until(() => runnerOf(harness, target.agent.id)!.closed, 'the target to stop');
  const review = await client.request('agent.create', {
    session: session.id,
    name: 'cache-check',
    task: 't',
    kind: 'review',
    target: 'cache',
    mode: 'cold',
    mission: 'Review cache.',
  });
  await finish('cache-check', {
    findings: [{ severity: 'blocking', location: 'cart.ts:3', text: 'never expires' }],
  });
  const decided = await client.request('findings.decide', {
    session: session.id,
    agent: 'cache-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  expect(decided).toMatchObject({ outcome: 'closed', sent: [1] });
  const woken = runnerOf(harness, target.agent.id)!;
  expect(woken.resumed).toBeDefined();
  expect(woken.sent[0]?.text).toContain('1. [blocking] cart.ts:3: never expires');
  await until(() => runnerOf(harness, review.agent.id)!.closed, 'the review to stop');
});

test('a harness that fails keeps the write and notes why; a closed session stops its agents', async () => {
  const { client, session, harness, env } = await boot();
  harness.startError = new Error('claude not found');
  const created = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  expect(created.agent.status).toBe('running');
  const store = openCarnetStore({ env });
  try {
    expect(store.forSession(session.id).agents.require(session.id, 'look').note).toBe(
      'did not start: claude not found',
    );
  } finally {
    store.close();
  }
  const marking = openCarnetStore({ env });
  marking
    .forSession(session.id)
    .agents.markStopped(created.agent.id, { kind: 'down', cause: 'its process died' });
  marking.close();
  delete harness.startError;
  await client.request('agent.modify', { session: session.id, agent: 'look', text: 'Retry' });
  const runner = runnerOf(harness, created.agent.id)!;
  await until(() => runner.sent.length === 2, 'the brief and the retry');
  const started = openCarnetStore({ env });
  try {
    await until(
      () => started.forSession(session.id).agents.require(session.id, 'look').stopped === null,
      'the stop to clear',
    );
  } finally {
    started.close();
  }

  await client.request('session.close', { session: session.id });
  expect(runner.closed).toBe(true);
  const reopened = openCarnetStore({ env });
  try {
    expect(
      reopened.forSession(session.id).agents.require(session.id, 'look').stopped,
    ).toMatchObject({ kind: 'down', cause: 'session closed' });
  } finally {
    reopened.close();
  }
});

test('a deferred fork kept across a restart starts when its session is resumed', async () => {
  const { root, env } = home();
  const store = openCarnetStore({ env });
  const carnet = store.workspace('shop');
  const { session } = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  carnet.sessions.attach(session.id, { kind: 'server' });
  const { agent } = carnet.agents.create(session.id, {
    name: 'look',
    task: 'Look',
    kind: 'research',
    cold: true,
    mission: 'Look.',
  });
  carnet.agents.setDeferred(agent.id, true);
  store.close();
  const { harness, server } = await serve(root, env);
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const held = openCarnetStore({ env });
  try {
    expect(held.forSession(session.id).agents.require(session.id, 'look')).toMatchObject({
      status: 'running',
      deferred: true,
      stopped: { kind: 'down', cause: 'server restarted' },
    });
  } finally {
    held.close();
  }
  await client.request('session.resume', { session: session.id });
  await until(() => runnerOf(harness, agent.id) !== undefined, 'the deferred fork');
  const reopened = openCarnetStore({ env });
  try {
    expect(reopened.forSession(session.id).agents.require(session.id, 'look').deferred).toBe(false);
  } finally {
    reopened.close();
  }
});

test('an explicit effort is kept when the agent resumes after a restart', async () => {
  const { root, env } = home();
  const store = openCarnetStore({ env });
  const carnet = store.workspace('shop');
  const { session } = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  carnet.sessions.attach(session.id, { kind: 'server' });
  const { agent } = carnet.agents.create(session.id, {
    name: 'look',
    task: 'Look',
    kind: 'research',
    cold: true,
    mission: 'Look.',
  });
  carnet.agents.setEffort(agent.id, 'high');
  store.close();
  const { harness, server } = await serve(root, env);
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  await client.request('session.resume', { session: session.id });
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'go on',
  });
  await until(() => runnerOf(harness, agent.id) !== undefined, 'the resumed agent');
  expect(runnerOf(harness, agent.id)?.opts.effort).toBe('high');
});

test('agents a dead server left running are marked down until a gesture resumes them', async () => {
  const { root, env } = home();
  const store = openCarnetStore({ env });
  const carnet = store.workspace('shop');
  const { session } = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  carnet.sessions.attach(session.id, { kind: 'server' });
  carnet.agents.create(session.id, {
    name: 'look',
    task: 't',
    kind: 'research',
    cold: true,
    mission: 'Look.',
  });
  store.close();
  const { server } = await serve(root, env);
  const reopened = openCarnetStore({ env });
  try {
    expect(reopened.forSession(session.id).agents.require(session.id, 'look')).toMatchObject({
      status: 'running',
      stopped: { kind: 'down', cause: 'server restarted' },
    });
  } finally {
    reopened.close();
  }
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  await client.request('session.resume', { session: session.id });
  const { sessions } = await client.request('session.list', { workspace: 'shop' });
  expect(sessions[0]!.can).toMatchObject({ done: true });
});

test("a fork launched with no effort runs at the main's, which survives the main's resume", async () => {
  const { root, env } = home();
  const { harness, server } = await serve(root, env);
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
    effort: 'high',
  });
  expect(session.effort).toBe('high');
  const replied = next(client, 'chat.message', (payload) => payload.agent === undefined);
  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'hi' });
  await replied;
  const created = await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Plan the ttl',
    kind: 'plan',
    mode: 'fork',
  });
  expect(created).toMatchObject({ mode: 'fork', effort: 'high', agent: { effort: 'high' } });
  await until(() => runnerOf(harness, created.agent.id) !== undefined, 'the fork');
  expect(runnerOf(harness, created.agent.id)?.opts.effort).toBe('high');

  await client.request('session.close', { session: session.id });
  await client.request('session.resume', { session: session.id });
  expect(harness.runners.at(-1)?.opts).toMatchObject({ access: 'main', effort: 'high' });
});

test("a config's model and effort reach a cold agent's runner, a main's agent_create too", async () => {
  const { client, session, harness, env } = await boot();
  const path = globalConfigPath(rucherPaths(env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ run: { review: { model: 'opus', effort: 'low' } } }));
  const review = await client.request('agent.create', {
    session: session.id,
    name: 'audit',
    task: 'Review the cart',
    kind: 'review',
    mode: 'cold',
    mission: 'Review the cart.',
    target: 'main',
  });
  expect(review).toMatchObject({ model: 'opus', effort: 'low' });
  await until(() => runnerOf(harness, review.agent.id) !== undefined, 'the review');
  expect(runnerOf(harness, review.agent.id)!.opts).toMatchObject({ model: 'opus', effort: 'low' });

  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: call('agent_create', {
      name: 'ttl',
      task: 'Find the ttl',
      kind: 'research',
      cold: true,
      mission: 'Find the ttl.',
      effort: 'medium',
    }),
  });
  await until(() => harness.runners.length === 3, 'the research');
  expect(harness.runners[2]!.opts.effort).toBe('medium');
  await expect(
    client.request('agent.create', {
      session: session.id,
      name: 'far',
      task: 't',
      kind: 'research',
      mode: 'cold',
      mission: 'Look.',
      model: 'opus',
      effort: 'max',
    }),
  ).rejects.toThrow('does not take effort max');
});

test('a message waits for a changed effort, in order, whether the runner stops or refuses', async () => {
  const { client, session, harness, env } = await boot();
  const created = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
    effort: 'low',
  });
  const id = created.agent.id;
  const store = openCarnetStore({ env });
  cleanups.unshift(() => store.close());
  const asks: { effort: string; done: () => void; refuse: () => void }[] = [];
  const runner = () => runnerOf(harness, id)!;
  const slow = (target: FakeRunner) =>
    Object.assign(target, {
      setEffort: (effort: string) =>
        new Promise<void>((done, reject) => {
          asks.push({ effort, done, refuse: () => reject(new Error('refused')) });
        }),
    });
  const change = (effort: string) => store.forSession(session.id).agents.setEffort(id, effort);
  const send = (text: string) =>
    client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name: 'look' },
      text,
    });
  const read = (target: FakeRunner) => target.sent.map((input) => input.text.split('\n').at(-1));
  await until(() => runner() !== undefined && runner().sent.length === 1, 'the brief');
  const first = slow(runner());

  change('medium');
  const one = send('one');
  await until(() => asks.length === 1, 'the change');
  const two = send('two');
  expect(first.sent).toHaveLength(1);
  asks[0]!.done();
  await Promise.all([one, two]);
  await until(() => first.sent.length === 3, 'both messages');
  expect(read(first).slice(1)).toEqual(['one', 'two']);
  expect(asks).toHaveLength(1);

  change('high');
  const three = send('three');
  await until(() => asks.length === 2, 'the change');
  asks[1]!.refuse();
  await three;
  await until(() => first.sent.length === 4, 'the message');
  const four = send('four');
  await until(() => asks.length === 3, 'the retry');

  await first.close();
  asks[2]!.done();
  await four;
  await until(() => runner() !== first, 'the resumed runner');
  await until(() => read(runner()).includes('four'), 'the message');
  expect(runner().opts.effort).toBe('high');
  expect(read(first)).not.toContain('four');
});

test('a session closing by the time the catalogue is read gets no agent', async () => {
  const { client, session, harness, main } = await boot();
  let closed!: () => void;
  main.closeGate = new Promise((resolve) => (closed = resolve));
  let release!: () => void;
  let reading = false;
  harness.models = () =>
    new Promise((resolve) => {
      reading = true;
      release = () => resolve([]);
    });
  const created = client.request('agent.create', {
    session: session.id,
    name: 'late',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const refused = expect(created).rejects.toThrow();
  await until(() => reading, 'the read');
  const closing = client.request('session.close', { session: session.id });
  await until(() => main.closed, 'the close');
  release();
  await refused;
  closed();
  await closing;
  expect(harness.runners).toHaveLength(1);
});

test('the model a runner reports fills an unknown model, never one already known', async () => {
  const { client, session, harness, main, env } = await boot();
  main.report({ type: 'run', model: 'claude-opus-4-5' });
  const created = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Look',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const runner = runnerOf(harness, created.agent.id)!;
  runner.report({ type: 'run', model: 'claude-sonnet-4-6' });
  runner.report({ type: 'run', model: 'claude-haiku-4-5' });
  const read = () => {
    const store = openCarnetStore({ env });
    try {
      const carnet = store.forSession(session.id);
      return {
        main: carnet.sessions.require(session.id).model,
        agent: carnet.agents.require(session.id, 'look').model,
      };
    } finally {
      store.close();
    }
  };
  await until(() => read().agent !== null && read().main !== null, 'the reported models');
  expect(read()).toEqual({ main: 'claude-opus-4-5', agent: 'claude-sonnet-4-6' });
});

test('chat.send carries images to the main and to an agent; a harness without images refuses', async () => {
  const { client, session, harness, main } = await boot();
  const images = [{ mediaType: 'image/png' as const, data: 'iVBORw0KGgo=' }];
  const target = { session: session.id };
  await expect(
    client.request('chat.send', { ...target, target: { to: 'main' }, text: 'look', images }),
  ).rejects.toThrow(/images/);
  expect(main.sent).toHaveLength(0);

  harness.capabilities.images = true;
  const { runners } = await client.request('state.snapshot', { workspace: 'shop' });
  expect(runners.find((info) => info.agent === null)?.images).toBe(true);
  await client.request('chat.send', { ...target, target: { to: 'main' }, text: '', images });
  expect(main.sent.at(-1)).toMatchObject({ images });

  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const runner = runnerOf(harness, agent.id)!;
  await until(() => runner.sent.length === 1, 'the brief');
  await client.request('chat.send', {
    ...target,
    target: { to: 'agent', name: 'look' },
    text: 'this one',
    images,
  });
  expect(runner.sent.at(-1)).toEqual({
    id: expect.any(String),
    text: 'this one',
    images: [{ ...images[0], number: 1 }],
  });
  await client.request('chat.send', { ...target, target: { to: 'main' }, text: 'plain' });
  expect(main.sent.at(-1)).not.toHaveProperty('images');
});

test("a message with images to a fork deferred behind the main's turn reaches it when it starts", async () => {
  const { client, session, harness } = await boot();
  harness.capabilities.images = true;
  const replied = next(client, 'chat.message', (payload) => payload.agent === undefined);
  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'hi' });
  await replied;
  const asked = next(client, 'permission.requested');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: 'ask pnpm add ioredis',
  });
  const request = await asked;
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Plan the ttl',
    kind: 'plan',
    mode: 'fork',
  });
  const images = [{ mediaType: 'image/png' as const, data: 'iVBORw0KGgo=' }];
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'ttl' },
    text: 'with this',
    images,
  });
  expect(runnerOf(harness, agent.id)).toBeUndefined();
  await client.request('permission.resolve', { id: request.id, decision: 'deny' });
  await until(() => runnerOf(harness, agent.id) !== undefined, 'the fork');
  const fork = runnerOf(harness, agent.id)!;
  await until(() => fork.sent.length === 2, 'the fork messages');
  expect(fork.sent[1]).toEqual({
    id: expect.any(String),
    text: 'with this',
    images: [{ ...images[0], number: 1 }],
  });
});

const LOOK = {
  name: 'look',
  task: 'Look',
  kind: 'research',
  mode: 'cold' as const,
  mission: 'Find where carts expire.',
};

test('an agent stopped before its brief gets it with the next message', async () => {
  const { client, session, harness } = await boot();
  let release!: () => void;
  harness.usageGate = new Promise((resolve) => (release = resolve));
  const created = client.request('agent.create', { session: session.id, ...LOOK });
  await until(() => harness.runners.length === 2, 'the runner');
  delete harness.usageGate;
  const first = harness.runners[1]!;
  await client.request('session.close', { session: session.id });
  release();
  const { agent } = await created;
  expect(first.sent).toEqual([]);

  await client.request('session.resume', { session: session.id });
  await client.request('agent.modify', { session: session.id, agent: 'look', text: 'Go on' });
  const again = runnerOf(harness, agent.id)!;
  expect(again).not.toBe(first);
  expect(again.resumed).toBeUndefined();
  expect(again.sent).toHaveLength(2);
  expect(again.sent[0]!.text).toContain('Find where carts expire.');
  expect(again.sent[1]!.text).toBe('Go on');
});

test('a brief that fails to go out stops the runner, and the next message carries it', async () => {
  const { client, session, harness } = await boot();
  const start = harness.start.bind(harness);
  harness.start = (opts) => {
    const runner = start(opts);
    runner.send = () => Promise.reject(new Error('boom'));
    return runner;
  };
  const { agent } = await client.request('agent.create', { session: session.id, ...LOOK });
  harness.start = start;
  expect(agent.note).toBe('did not start: boom');
  expect(runnerOf(harness, agent.id)!.closed).toBe(true);
  expect((await client.request('server.status', {})).runners).toBe(1);

  await client.request('agent.modify', { session: session.id, agent: 'look', text: 'Go on' });
  const again = runnerOf(harness, agent.id)!;
  expect(again.sent.map((input) => input.text)).toEqual([
    expect.stringContaining('Find where carts expire.'),
    'Go on',
  ]);
});

test('a session refuses new agents until its main has stopped, and keeps no runner', async () => {
  const { client, session, main, harness, report } = await boot();
  await client.request('agent.create', { session: session.id, ...LOOK });
  const done = next(client, 'agent.done');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: call('agent_done', { name: 'look', report_path: report('look') }),
  });
  await done;
  let release!: () => void;
  main.closeGate = new Promise((resolve) => (release = resolve));
  const closing = client.request('session.close', { session: session.id });
  await until(() => main.closed, 'the main to start closing');

  const started = harness.runners.length;
  await expect(
    client.request('agent.create', { session: session.id, ...LOOK, name: 'late' }),
  ).rejects.toThrow(/is closing/);
  await expect(
    client.request('agent.promote', { session: session.id, agent: 'look', kind: 'plan' }),
  ).rejects.toThrow(/is closing/);
  await expect(
    client.request('agent.next', {
      session: session.id,
      agent: 'look',
      option: { type: 'promote', label: 'Promote', recommended: false, kind: 'plan' },
    }),
  ).rejects.toThrow(/is closing/);
  // A gesture that is not refused starts nothing either.
  await client.request('agent.modify', { session: session.id, agent: 'look', text: 'Go on' });
  release();
  await closing;

  const { agents } = await client.request('agent.list', { session: session.id, all: true });
  expect(agents.map((agent) => [agent.name, agent.kind])).toEqual([['look', 'research']]);
  expect(harness.runners).toHaveLength(started);
  expect((await client.request('server.status', {})).runners).toBe(0);
});

test('a hand-in is published when a thread settled while its agent worked', async () => {
  const { client, session, report } = await boot();
  await client.request('agent.create', { session: session.id, ...LOOK, name: 'ttl', kind: 'plan' });
  const say = (text: string) =>
    client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name: 'ttl' },
      text,
    });
  const asked = next(client, 'agent.done');
  await say(
    call('agent_done', {
      name: 'ttl',
      report_path: report('ttl', '## Plan\n\n1. x\n'),
      questions: [
        { text: 'Where?', recommendation: 'Redis' },
        { text: 'How long?', recommendation: '1 h' },
      ],
    }),
  );
  await asked;
  const answer = (n: number, text: string) =>
    client.request('questions.answer', {
      session: session.id,
      agent: 'ttl',
      answers: [{ n, answer: text }],
    });
  await answer(1, 'discuss');
  await answer(2, 'discuss');
  await client.request('agent.modify', { session: session.id, agent: 'ttl', text: 'Rework' });
  expect((await answer(1, 'Redis')).agent.status).toBe('running');
  const again = next(client, 'agent.done');
  await say(call('agent_done', { name: 'ttl', report_path: report('ttl', '## Plan\n\n1. y\n') }));
  expect((await again).agent).toBe('ttl');
});

test('a thread opened after agent_done leaves the agent discussing, announced once', async () => {
  const { env, client, session, harness, report } = await boot();
  const { agent } = await client.request('agent.create', {
    session: session.id,
    ...LOOK,
    name: 'ttl',
    kind: 'plan',
  });
  const done: EventPayload<'agent.done'>[] = [];
  client.on('agent.done', (payload) => done.push(payload));
  const store = openCarnetStore({ env });
  cleanups.unshift(() => store.close());
  const carnet = store.forSession(session.id);
  // The brief's turn is over: only the turn reported below publishes the end.
  await until(() => /turn ended/.test(carnet.agents.byId(agent.id)?.note ?? ''), 'the first turn');
  carnet.agents.finishWith(session.id, 'ttl', {
    reportPath: report('ttl', '## Plan\n\n1. x\n'),
    questions: [{ text: 'Where?', recommendation: 'Redis' }],
  });
  const discussed = await client.request('questions.answer', {
    session: session.id,
    agent: 'ttl',
    answers: [{ n: 1, answer: 'discuss' }],
  });
  expect(discussed.agent.status).toBe('running');
  const runner = runnerOf(harness, agent.id)!;
  runner.report({ type: 'turn-end', reason: 'done' });
  await until(() => runner.closed, 'the runner to close');
  const { agents } = await client.request('agent.list', { session: session.id });
  expect(agents.find((item) => item.name === 'ttl')?.status).toBe('discussing');
  expect(done).toMatchObject([{ agent: 'ttl', status: 'discussing' }]);
});

test('Later through questions.answer leaves a running agent at work', async () => {
  const { client, session, report } = await boot();
  await client.request('agent.create', { session: session.id, ...LOOK, name: 'ttl', kind: 'plan' });
  const asked = next(client, 'agent.done');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'ttl' },
    text: call('agent_done', {
      name: 'ttl',
      report_path: report('ttl', '## Plan\n\n1. x\n'),
      questions: [
        { text: 'Where?', recommendation: 'Redis' },
        { text: 'How long?', recommendation: '1 h' },
      ],
    }),
  });
  await asked;
  await client.request('questions.answer', {
    session: session.id,
    agent: 'ttl',
    answers: [
      { n: 1, answer: 'discuss' },
      { n: 2, answer: 'discuss' },
    ],
  });
  await client.request('agent.modify', { session: session.id, agent: 'ttl', text: 'Rework' });
  const answered = await client.request('questions.answer', {
    session: session.id,
    agent: 'ttl',
    answers: [
      { n: 1, answer: 'Redis' },
      { n: 2, answer: 'later' },
    ],
  });
  expect(answered.agent.status).toBe('running');
  const questions = await client.request('questions.list', {
    session: session.id,
    agent: 'ttl',
    all: true,
  });
  expect(questions.questions.find((question) => question.n === 1)?.answer).toBe('Redis');
});

test("a message queued for an agent keeps its runner at its turn's end, and is told when read", async () => {
  const { client, session, harness } = await boot();
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const runner = runnerOf(harness, agent.id)!;
  await until(() => runner.sent.length === 1, 'the brief');
  const events: string[] = [];
  client.on('chat.queued', (event) => events.push(`${event.agent} queued ${event.text}`));
  client.on('chat.message', (event) => {
    if (event.role === 'user') events.push(`${event.agent} ${event.text}`);
  });
  const send = (text: string) =>
    client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name: 'look' },
      text,
    });
  await send('ask first');
  runner.holding = true;
  await send('second');
  runner.report({ type: 'turn-end', reason: 'done' });
  expect(
    (await client.request('chat.history', { session: session.id, agent: 'look' })).queued,
  ).toMatchObject([{ text: 'second' }]);
  expect(runner.closed).toBe(false);
  await runner.read('prompt');
  await until(() => events.length === 3, 'the delivery');
  expect(events).toEqual(['look ask first', 'look queued second', 'look second']);
});

test.each(['claude-code', 'grok-build'])(
  'an agent of a %s session still tells its context after a restart',
  async (harness) => {
    const { root, env } = home();
    const store = openCarnetStore({ env });
    const carnet = store.workspace('shop');
    const { session } = prepareServerNew(carnet, {
      kind: 'active',
      name: 'cart',
      harness,
      env,
    });
    carnet.sessions.attach(session.id, { kind: 'server' });
    const { agent } = carnet.agents.create(session.id, {
      name: 'look',
      task: 't',
      kind: 'research',
      harness: 'claude-code',
      cold: true,
      mission: 'Look.',
    });
    carnet.agents.setHarnessRef(agent.id, 'ref-look');
    const folder = claudeProjectFolder(agentFence(carnet, agent).cwd, env);
    store.close();
    mkdirSync(folder, { recursive: true });
    const transcript = join(folder, 'ref-look.jsonl');
    const usage = { input_tokens: 1_000, cache_read_input_tokens: 41_000, output_tokens: 9 };
    writeFileSync(
      transcript,
      `${JSON.stringify({ type: 'assistant', message: { id: 'a', usage } })}\n`,
    );
    const { server } = await serve(root, env);
    const client = await connectOrSpawn({
      socketPath: server.socketPath,
      clientInfo: { name: 'test' },
    });
    cleanups.unshift(() => client.close());
    const told = async () => {
      const { agents } = await client.request('agent.list', { session: session.id });
      return agents[0];
    };
    expect(await told()).toMatchObject({ contextTokens: 42_000, doing: 'down' });
    rmSync(transcript);
    expect(await told()).toMatchObject({ contextTokens: 42_000 });
  },
);

test('the context and the effort a runner reported outlive it', async () => {
  const { client, session, harness } = await boot();
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  await until(() => runnerOf(harness, agent.id) !== undefined, 'the agent');
  const runner = runnerOf(harness, agent.id)!;
  runner.gauge = { tokens: 48_000, autoCompact: true };
  runner.report({ type: 'run', effort: 'medium' });
  const context = next(client, 'context', (payload) => payload.agent === 'look');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'go on',
  });
  await context;
  await client.request('session.close', { session: session.id });
  const { agents } = await client.request('agent.list', { session: session.id });
  expect(agents[0]).toMatchObject({ contextTokens: 48_000, effort: 'medium' });
  expect(agents[0]?.runLabel).toMatch(/^claude·cold.*·medium$/);
});

test('an effort seen running shows, and no launch passes it on', async () => {
  const { client, session, harness, main } = await boot();
  main.report({ type: 'run', effort: 'high' });
  const replied = next(client, 'chat.message', (payload) => payload.agent === undefined);
  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'hi' });
  await replied;
  const seen = async () => {
    const { workspaces } = await client.request('state.snapshot', {});
    return workspaces[0]!.sessions[0]!;
  };
  expect((await client.request('session.list', {})).sessions[0]).toMatchObject({
    effort: 'high',
    runTag: 'cc·high',
  });
  const created = await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Plan the ttl',
    kind: 'plan',
    mode: 'fork',
  });
  expect(created).toMatchObject({ mode: 'fork', effort: null, agent: { effort: null } });
  await until(() => runnerOf(harness, created.agent.id) !== undefined, 'the fork');
  expect(runnerOf(harness, created.agent.id)?.opts).not.toHaveProperty('effort');
  expect(await seen()).toMatchObject({ effort: 'high', runLabel: 'claude·high' });
  await client.request('session.close', { session: session.id });
  await client.request('session.resume', { session: session.id });
  expect(harness.runners.at(-1)?.opts).toMatchObject({ access: 'main' });
  expect(harness.runners.at(-1)?.opts).not.toHaveProperty('effort');
  expect(await seen()).toMatchObject({ effort: null, runLabel: 'claude' });
});

test('an agent that waits for a permission says so', async () => {
  const { client, session } = await boot();
  await client.request('agent.create', { session: session.id, ...LOOK });
  const asked = next(client, 'permission.requested');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'ask to run the tests',
  });
  await asked;
  const { agents } = await client.request('agent.list', { session: session.id });
  expect(agents[0]).toMatchObject({ status: 'running', doing: 'permission' });
  const { workspaces } = await client.request('state.snapshot', {});
  expect(workspaces[0]!.sessions[0]!.agents[0]).toMatchObject({ doing: 'permission' });
});

test("a session's context is told without a runner, its transcript read once", async () => {
  const { root, env } = home();
  const store = openCarnetStore({ env });
  const carnet = store.workspace('shop');
  const { session } = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  // The snapshot shows no session without an agent.
  carnet.agents.create(session.id, {
    name: 'look',
    task: 't',
    kind: 'research',
    cold: true,
    mission: 'Look.',
  });
  store.close();
  const folder = claudeProjectFolder(session.cwd!, env);
  mkdirSync(folder, { recursive: true });
  const transcript = join(folder, `${session.id}.jsonl`);
  const usage = { input_tokens: 1_000, cache_read_input_tokens: 41_000, output_tokens: 9 };
  writeFileSync(
    transcript,
    `${JSON.stringify({ type: 'assistant', message: { id: 'a', usage } })}\n`,
  );
  const { server } = await serve(root, env);
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const told = async () => {
    const { workspaces } = await client.request('state.snapshot', {});
    const { sessions } = await client.request('session.list', {});
    return [workspaces[0]?.sessions[0]?.contextTokens, sessions[0]?.contextTokens];
  };
  expect(await told()).toEqual([42_000, 42_000]);
  rmSync(transcript);
  expect(await told()).toEqual([42_000, 42_000]);
});

test("a session keeps the context its runner last told once it's closed", async () => {
  const { client, session, main } = await boot();
  const context = next(client, 'context');
  main.report({ type: 'context', tokens: 61_000, autoCompact: true });
  await context;
  await client.request('session.close', { session: session.id });
  const { sessions } = await client.request('session.list', {});
  expect(sessions[0]).toMatchObject({ contextTokens: 61_000 });
});

test("a Modify sent during an agent's turn holds its runner, and clients see nothing queued", async () => {
  const { client, session, harness } = await boot();
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'ask look',
  });
  const runner = runnerOf(harness, agent.id)!;
  await until(() => runner.sent.length === 1, 'the brief');
  const events: string[] = [];
  client.on('chat.queued', (event) => events.push(`queued ${event.text}`));
  client.on('chat.message', (event) => {
    if (event.kind === undefined && event.role === 'user') events.push(`user ${event.text}`);
  });
  const activity = async () =>
    (await client.request('state.snapshot', {})).runners.find((item) => item.agent === 'look')
      ?.activity;
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'ask first',
  });
  runner.holding = true;
  await client.request('agent.modify', { session: session.id, agent: 'look', text: 'Wider.' });
  expect(runner.unread.map((input) => input.text)).toEqual(['Wider.']);
  runner.report({ type: 'turn-end', reason: 'done' });
  expect(await activity()).toBe('working');
  await runner.read('prompt');
  await until(() => runner.unread.length === 0, 'the read');
  await until(async () => (await activity()) === 'idle', 'the end of the turn');
  expect(events).toEqual(['user ask first']);

  // Taken while idle, it opens the turn: that turn's end is the runner's, read or not.
  await client.request('agent.modify', { session: session.id, agent: 'look', text: 'Deeper.' });
  runner.report({ type: 'turn-end', reason: 'done' });
  await until(async () => (await activity()) === 'idle', 'the end of the turn');
  expect(events).toEqual(['user ask first']);
});

test("an agent's compactions are counted once, across a restart and a session merge", async () => {
  const { env, server, client, session, harness } = await boot();
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Look',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const runner = runnerOf(harness, agent.id)!;
  for (const id of ['u1', 'u1', 'u2']) {
    runner.report({ type: 'compacted', id, trigger: 'auto', preTokens: 300_000 });
  }
  const { session: other } = await client.request('session.create', {
    workspace: 'shop',
    name: 'checkout',
    kind: 'active',
  });
  const counted = () => {
    const store = openCarnetStore({ env });
    try {
      return store.workspace('shop').events.compactions(agent.id);
    } finally {
      store.close();
    }
  };
  await until(() => counted() === 2, 'both compactions');
  client.close();
  await server.stop();
  const store = openCarnetStore({ env });
  try {
    store.workspace('shop').sessions.merge(session.id, other.id);
  } finally {
    store.close();
  }
  expect(counted()).toBe(2);
});

const NEAR = { ...GAUGE, tokens: 300_000 };
const WARNING = 'Your context is close to being compacted.';

// The PostToolUse hook as the server wires it, for one agent.
function toolHook(env: NodeJS.ProcessEnv, channel: MainChannel, session: string, agent: number) {
  return () => {
    const store = openCarnetStore({ env });
    try {
      return hooks(store, channel).postToolUse(session, agent);
    } finally {
      store.close();
    }
  };
}

function inCarnet<T>(env: NodeJS.ProcessEnv, read: (carnet: Carnet) => T): T {
  const store = openCarnetStore({ env });
  try {
    return read(store.workspace('shop'));
  } finally {
    store.close();
  }
}

async function agentAt(
  booted: Awaited<ReturnType<typeof boot>>,
  gauge: ContextGauge,
  kind = 'research',
) {
  const { env, client, channel, session, harness } = booted;
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Look',
    kind,
    mode: 'cold',
    mission: 'Look.',
  });
  const runner = runnerOf(harness, agent.id)!;
  await until(() => runner.sent.length === 1, 'the brief');
  const context = next(client, 'context', (payload) => payload.agent === 'look');
  runner.report({ type: 'context', ...gauge });
  await context;
  return { agent, runner, hook: toolHook(env, channel, session.id, agent.id) };
}

const warned = (env: NodeJS.ProcessEnv, id: number) =>
  inCarnet(env, (carnet) => carnet.events.hasAgentEvent(id, 'context_warned'));

test('past the soft threshold an agent is suggested a compaction, and not yet warned', async () => {
  const booted = await boot();
  const { agent, hook } = await agentAt(booted, { ...GAUGE, tokens: 250_000 });
  const { runners } = await booted.client.request('state.snapshot', { workspace: 'shop' });
  expect(runners.find((info) => info.agent === 'look')?.context).toMatchObject({
    tokens: 250_000,
    compactSuggested: true,
  });
  expect(hook()).toBeUndefined();
  expect(warned(booted.env, agent.id)).toBe(false);
});

test('an agent near a compaction is warned once, across a restart, and again after one', async () => {
  const booted = await boot();
  const { env, root, server, client, session } = booted;
  const { agent, runner, hook } = await agentAt(booted, NEAR);
  const sent = runner.sent.length;

  const warning = hook();
  expect(warning).toContain(WARNING);
  expect(warning).toContain(`look-${agent.id}.md`);
  for (let i = 0; i < 5; i++) expect(hook()).toBeUndefined();
  expect(runner.sent).toHaveLength(sent);
  const { runners } = await client.request('state.snapshot', { workspace: 'shop' });
  expect(runners.find((info) => info.agent === 'look')?.activity).toBe('idle');

  client.close();
  await server.stop();
  const again = await serve(root, env);
  const other = await connectOrSpawn({
    socketPath: again.server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => other.close());
  await other.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'go on',
  });
  const resumed = runnerOf(again.harness, agent.id)!;
  const report = async (gauge: ContextGauge) => {
    const context = next(other, 'context', (payload) => payload.agent === 'look');
    resumed.report({ type: 'context', ...gauge });
    await context;
  };
  const after = toolHook(env, again.channel, session.id, agent.id);
  await report(NEAR);
  expect(after()).toBeUndefined();

  resumed.report({ type: 'compacted', id: 'u1', trigger: 'auto', preTokens: 300_000 });
  await until(
    () => inCarnet(env, (carnet) => carnet.events.compactions(agent.id)) === 1,
    'the compaction',
  );
  // The gauge still holds what came before.
  expect(after()).toBeUndefined();
  await report(NEAR);
  expect(after()).toContain(WARNING);
  expect(after()).toBeUndefined();
  const types = inCarnet(env, (carnet) => carnet.events.read(session.id, 100)).map(
    (event) => event.type,
  );
  expect(types).not.toContain('context_warned');
});

test('no warning while auto-compaction is off', async () => {
  const booted = await boot();
  const { agent, hook } = await agentAt(booted, {
    tokens: 390_000,
    window: 400_000,
    autoCompact: false,
  });
  expect(hook()).toBeUndefined();
  expect(warned(booted.env, agent.id)).toBe(false);
});

test('a worktree agent near a compaction is told nothing, and it is recorded', async () => {
  const booted = await boot();
  const { agent, hook } = await agentAt(booted, NEAR, 'implement');
  expect(hook()).toBeUndefined();
  expect(warned(booted.env, agent.id)).toBe(true);
});

test('a tool call reads the gauge again at most every 30 seconds', async () => {
  const booted = await boot();
  const { runner, hook } = await agentAt(booted, { ...GAUGE, tokens: 100_000 });
  let now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  cleanups.push(() => clock.mockRestore());
  const read = vi.spyOn(runner, 'readUsage');
  let release!: () => void;
  runner.usageGate = new Promise((resolve) => (release = resolve));
  runner.live = { turnTokens: 0, context: NEAR };

  expect(hook()).toBeUndefined();
  now += 60_000;
  // One read at a time.
  expect(hook()).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(1);
  const context = next(booted.client, 'context', (payload) => payload.tokens === NEAR.tokens);
  release();
  await context;
  expect(hook()).toContain(WARNING);
  expect(read).toHaveBeenCalledTimes(2);
  now += 29_000;
  hook();
  expect(read).toHaveBeenCalledTimes(2);
});

test('a gauge read across a compaction is dropped', async () => {
  const booted = await boot();
  const { agent, runner, hook } = await agentAt(booted, { ...GAUGE, tokens: 100_000 });
  let release!: () => void;
  runner.usageGate = new Promise((resolve) => (release = resolve));
  runner.live = { turnTokens: 0, context: NEAR };
  expect(hook()).toBeUndefined();
  runner.report({ type: 'compacted', id: 'u1', trigger: 'auto' });
  await until(
    () => inCarnet(booted.env, (carnet) => carnet.events.compactions(agent.id)) === 1,
    'the compaction',
  );
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(hook()).toBeUndefined();
  expect(warned(booted.env, agent.id)).toBe(false);
});

test('the usage a finished agent is logged with starts at what its first call read', async () => {
  const { env, client, session, harness, report } = await boot();
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  runnerOf(harness, agent.id)!.turnUsage = {
    cacheReadTokens: 1_200_000,
    firstContextTokens: 21_000,
    lastContextTokens: 67_000,
  };
  const done = next(client, 'agent.done');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: call('agent_done', { name: 'look', report_path: report('look') }),
  });
  await done;
  const store = openCarnetStore({ env });
  cleanups.push(() => store.close());
  const logged = () => {
    const events = store.workspace('shop').events.read(session.id);
    const finished = events.find((event) => event.type === 'finished');
    return finished && eventUsage(finished);
  };
  await until(() => logged() !== undefined, 'the usage in the journal');
  expect(logged()).toMatchObject({ firstContext: 21_000, lastContext: 67_000 });
});

test("a read-only agent's temporary folder is added for Claude Code, and nothing else is opened", async () => {
  const { env, root, client, session, harness } = await boot((root) => ({
    CLAUDE_CODE_TMPDIR: join(root, 'claude-tmp'),
  }));
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const { opts } = runnerOf(harness, agent.id)!;
  const temporary = join(
    env.CLAUDE_CODE_TMPDIR!,
    `claude-${process.getuid?.() ?? 0}`,
    `look-${agent.id}${dataSuffix(env)}`,
  );
  // The data this one may be a copy of holds an agent of the same name and number.
  const original = join(dirname(temporary), `look-${agent.id}`);
  mkdirSync(original, { recursive: true });
  expect(temporary).not.toBe(original);
  expect(existsSync(temporary)).toBe(true);
  expect(opts.dirs).toContain(temporary);
  expect(opts.roots).toContain(temporary);

  const store = openCarnetStore({ env });
  cleanups.push(() => store.close());
  const verdict = (path: string) =>
    guardServerCall(store.workspace('shop'), {
      session: session.id,
      agent: agent.id,
      tool: 'Write',
      input: { file_path: path },
      cwd: opts.cwd,
      access: 'read-only',
      fenced: false,
    });
  expect(verdict(join(temporary, 'script.sh'))).toBeUndefined();
  for (const path of [
    join(root, 'repos', 'shop-api', 'README.md'),
    join(opts.cwd, 'script.sh'),
    join(env.CLAUDE_CODE_TMPDIR!, 'script.sh'),
    join(temporary, '..', '..', 'script.sh'),
  ]) {
    expect(verdict(path), path).toMatchObject({ decision: 'deny' });
  }

  // Left full, with a link to a repo: the folder goes, what the link points to stays.
  const readme = join(root, 'repos', 'shop-api', 'README.md');
  writeFileSync(readme, 'kept');
  mkdirSync(join(temporary, 'clone'));
  writeFileSync(join(temporary, 'clone', 'a.ts'), '');
  symlinkSync(dirname(readme), join(temporary, 'clone', 'repo'));

  const discarded: unknown[] = [];
  harness.discardAgent = (...given) => discarded.push(given);
  expect(opts.runDirectory).toBe(opts.cwd);
  await client.request('agent.close', { session: session.id, agent: 'look' });
  await until(() => !existsSync(temporary), 'the temporary folder to go');
  expect(discarded).toEqual([[{ session: session.id, id: agent.id }, opts.cwd]]);
  expect(readFileSync(readme, 'utf8')).toBe('kept');
  expect(existsSync(original)).toBe(true);
});

test('a copy tells what it is, and resumes no agent whose worktree is outside it', async () => {
  const { env, root, client, session, harness, report } = await boot();
  const { data } = await client.request('server.status', {});
  expect(data).toMatchObject({ real: false, notice: `Test data · ${root}` });
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: call('agent_done', { name: 'look', report_path: report('look') }),
  });
  await until(() => runnerOf(harness, agent.id)!.closed, 'the runner to close');

  writeFileSync(join(root, 'copy.json'), JSON.stringify({ copiedAt: '2026-12-23T10:00:00.000Z' }));
  const elsewhere = mkdtempSync(join(tmpdir(), 'rucher-elsewhere-'));
  cleanups.push(() => rmSync(elsewhere, { recursive: true, force: true }));
  const carnet = openCarnetStore({ env });
  carnet
    .workspace('shop')
    .db.prepare('UPDATE agents SET isolated_space = ? WHERE id = ?')
    .run(elsewhere, agent.id);
  carnet.close();

  expect((await client.request('server.status', {})).data?.notice).toBe(
    `Test data · ${root} · copied on 23 Dec`,
  );
  const started = harness.runners.length;
  await expect(
    client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name: 'look' },
      text: 'go on',
    }),
  ).rejects.toThrow('Outside this copy: the worktree of look');
  expect(harness.runners).toHaveLength(started);

  await client.request('session.close', { session: session.id });
  const closed = harness.runners.length;
  await expect(
    client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name: 'look' },
      text: 'go on',
    }),
  ).rejects.toThrow('Outside this copy: the worktree of look');
  expect(harness.runners).toHaveLength(closed);
});

test.runIf(process.platform === 'linux')(
  'a process the harness reports is measured for its owner',
  async () => {
    const { root, env } = home();
    const { server, channel } = await serve(root, env);
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      env: { ...process.env, [PROCESS_MARK]: 'server-test' },
      stdio: 'ignore',
    });
    cleanups.push(() => void child.kill());
    channel.processStarted('s1', 4, child.pid!, 'server-test');
    await vi.waitFor(async () => {
      await server.machine.sample();
      expect(server.machine.usage()).toMatchObject([
        { owner: { session: 's1', agent: 4 }, processes: [{ pid: child.pid }] },
      ]);
    }, LONG);
  },
);

test('a message sent before the runner says it works is not lost when its turn ends', async () => {
  const { client, session, harness, report } = await boot();
  harness.mute = true;
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const runner = runnerOf(harness, agent.id)!;
  await until(() => runner.sent.length === 1, 'the brief');
  runner.holding = true;
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'one more thing',
  });
  const done = next(client, 'agent.done');
  // The brief's turn hands in and ends, the message still unread.
  await runner['run']([call('agent_done', { name: 'look', report_path: report('look') })]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(runner.closed).toBe(false);
  // Its hand-in is told once the message's own turn ends.
  await runner.read('prompt');
  await done;
});

test('an agent whose message fails or whose process dies is not left at work', async () => {
  const { client, session, harness } = await boot();
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  const runner = runnerOf(harness, agent.id)!;
  const activity = async () =>
    (await client.request('state.snapshot', {})).runners.find((item) => item.agent === 'look')
      ?.activity;
  await until(() => runner.sent.length === 1, 'the brief');
  runner.report({ type: 'turn-end', reason: 'done' });
  await vi.waitFor(async () => expect(await activity()).toBe('idle'), LONG);
  const send = runner.send.bind(runner);
  runner.send = () => Promise.reject(new Error('pipe closed'));
  const say = () =>
    client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name: 'look' },
      text: 'again',
    });
  await expect(say()).rejects.toThrow(/pipe closed/);
  expect(await activity()).toBe('idle');
  runner.send = send;
  runner.mute = true;
  runner.send = (input) => send({ text: input.text });
  await say();
  expect(await activity()).toBe('working');
  await runner.close();
  await vi.waitFor(async () => expect(await activity()).toBeUndefined(), LONG);
});

test('a verification with nothing to triage or apply closes itself, and its end is told', async () => {
  const { client, session, harness, report } = await boot();
  const created = await client.request('agent.create', {
    session: session.id,
    name: 'check',
    task: 't',
    kind: 'verify',
    mode: 'cold',
    mission: 'Check the cart.',
  });
  expect(created.agent).toMatchObject({ kind: 'verify', abbr: 'vf' });
  const runner = runnerOf(harness, created.agent.id)!;

  const done = next(client, 'agent.done');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'check' },
    text: call('agent_done', { name: 'check', report_path: report('check') }),
  });

  expect(await done).toMatchObject({ agent: 'check', status: 'closed' });
  await until(() => runner.closed, 'the runner to close');
});

// A research agent whose first turn is over, its runner up.
async function resting(compactTimeoutMs?: number, kind: 'research' | 'plan' = 'research') {
  const booted = await boot(undefined, compactTimeoutMs);
  const { client, session, harness, report } = booted;
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 'Look',
    kind,
    mode: 'cold',
    mission: 'Look.',
  });
  await until(() => !!runnerOf(harness, agent.id)?.sent.length, 'the brief');
  const runner = runnerOf(harness, agent.id)!;
  const target = { to: 'agent' as const, name: 'look' };
  const say = (text: string, timeoutMs?: number) =>
    client.request(
      'chat.send',
      { session: session.id, target, text },
      timeoutMs ? { timeoutMs } : undefined,
    );
  const handIn = (extra: Record<string, unknown> = {}) =>
    say(call('agent_done', { name: 'look', report_path: report('look'), ...extra }));
  const status = async () =>
    (await client.request('agent.list', { session: session.id })).agents[0]!.status;
  const compact = () => client.request('chat.compact', { session: session.id, target });
  const runners = () => booted.harness.runners.filter((one) => one.opts.agent?.id === agent.id);
  return { ...booted, agent, runner, runners, say, handIn, status, compact };
}

// Compacted during its turn, then handed in: its runner waits for the compaction.
async function compacting(extra: Record<string, unknown> = {}, limit?: number) {
  const booted = await resting(limit, extra.questions ? 'plan' : 'research');
  const { runner, say, compact, handIn, status } = booted;
  runner.compactHeld = true;
  await say('open');
  await compact();
  await handIn(extra);
  await vi.waitFor(async () => expect(await status()).not.toBe('running'), LONG);
  expect(runner.closed).toBe(false);
  return booted;
}

const QUESTION = { questions: [{ text: 'Which?', recommendation: 'a' }] };
const texts = (runner: FakeRunner) => runner.sent.map((input) => input.text).join('\n');
const pause = () => new Promise((resolve) => setTimeout(resolve, 100));

test('a compaction asked of an agent keeps its runner after the hand-in, until it ran', async () => {
  const { runner, compact } = await compacting();
  expect(await compact()).toEqual({ compacted: true });
  expect(runner.compactions).toBe(1);
  await runner.compactDone();
  await until(() => runner.closed, 'the runner to close');
});

test('a compaction that never comes back does not keep the runner', async () => {
  const { runner } = await compacting({}, 300);
  await until(() => runner.closed, 'the runner to close');
});

test('a thread message sent during the compaction stays in its thread', async () => {
  const { client, session, runner, runners } = await compacting(QUESTION);
  const withdrawn: unknown[] = [];
  client.on('chat.withdrawn', (event) => withdrawn.push(event));
  const { thread } = await client.request('discussion.open', {
    session: session.id,
    agent: 'look',
    item: 'question',
    n: 1,
  });
  const answer = next(client, 'chat.message', (message) => message.role === 'assistant');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'thread', id: thread.id },
    text: 'WHY',
  });
  await runner.compactDone();
  expect((await answer).thread).toBe(thread.id);
  expect(withdrawn).toEqual([]);
  expect(runners()).toHaveLength(1);
});

test('a Modify made during the compaction is in the conversation at once', async () => {
  const { client, session, runner, runners, status } = await compacting();
  await client.request('agent.modify', { session: session.id, agent: 'look', text: 'REDO-IT' });
  await vi.waitFor(() => expect(texts(runner)).toContain('REDO-IT'), LONG);
  expect(await status()).toBe('running');
  await runner.compactDone();
  await pause();
  expect(runner.closed).toBe(false);
  expect(runners()).toHaveLength(1);
});

test('a message sent during the compaction is not held, and is read once', async () => {
  const { client, runner, runners, say } = await compacting();
  const answer = next(client, 'chat.message', (message) => message.role === 'assistant');
  await say('HELLO', 1_000);
  await runner.compactDone();
  expect((await answer).text).toContain('HELLO');
  await until(() => runner.closed, 'the runner to close');
  expect(runners()).toHaveLength(1);
});

test('a message queued behind the compaction before the hand-in is read after it', async () => {
  const { client, runner, runners, say, compact, handIn, status } = await resting();
  const withdrawn: unknown[] = [];
  client.on('chat.withdrawn', (event) => withdrawn.push(event));
  runner.compactHeld = true;
  await say('open');
  await compact();
  runner.holding = true;
  await say('MORE');
  runner.holding = false;
  await handIn();
  await runner.compactDone();
  await pause();
  expect(runner.closed).toBe(false);
  await runner.read('prompt');
  await until(() => runner.closed, 'the runner to close');
  expect(await status()).not.toBe('running');
  expect(withdrawn).toEqual([]);
  expect(runners()).toHaveLength(1);
});

test('a turn cut short or a compaction that says nothing leaves none pending', async () => {
  const { runner, say, compact, handIn } = await resting();
  runner.compactHeld = true;
  await say('open');
  await compact();
  runner.report({ type: 'turn-end', reason: 'interrupted' });
  await pause();
  await say('open');
  await compact();
  expect(runner.compactions).toBe(2);
  await say('done');
  await runner.compactDone('unreported');
  await pause();
  await compact();
  expect(runner.compactions).toBe(3);
  await say('done');
  await runner.compactDone('unreported');
  await pause();
  await handIn();
  await until(() => runner.closed, 'the runner to close');
});

test('a message to all leaves an agent resting for its compaction alone', async () => {
  const { client, session, runner, runners } = await compacting();
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'all' },
    text: 'EVERYONE',
  });
  await pause();
  expect(texts(runner)).not.toContain('EVERYONE');
  await runner.compactDone();
  await until(() => runner.closed, 'the runner to close');
  expect(runners()).toHaveLength(1);
});

test('a process that dies at rest is only released', async () => {
  const { env, client, session, runner, runners, status } = await compacting();
  runner.die();
  await pause();
  expect(await status()).toBe('review');
  expect(
    (await client.request('agent.list', { session: session.id })).agents[0],
  ).not.toHaveProperty('stopped.kind');
  expect(
    inCarnet(env, (carnet) => carnet.mainContext.list(session.id).map((line) => line.kind)),
  ).not.toContain('agent.failed');
  expect(runners()).toHaveLength(1);
});

test('a process that dies with a Modify given during the compaction starts no other', async () => {
  const { client, session, runner, runners } = await compacting();
  await client.request('agent.modify', { session: session.id, agent: 'look', text: 'REDO-IT' });
  await vi.waitFor(() => expect(texts(runner)).toContain('REDO-IT'), LONG);
  runner.die();
  await pause();
  expect(runners()).toHaveLength(1);
});

test('a server that stops during the compaction closes the runner', async () => {
  const { server, runner, runners } = await compacting();
  await server.stop();
  expect(runner.closed).toBe(true);
  expect(runners()).toHaveLength(1);
});

test('compacting an agent that handed in is refused by its name', async () => {
  const { runner, handIn, compact } = await resting();
  await handIn();
  await until(() => runner.closed, 'the runner to close');
  await expect(compact()).rejects.toThrow('Agent look has handed in');
});

test('resuming a paused agent goes on with its conversation', async () => {
  const { client, session, harness, agent, runner, say } = await resting();
  const target = { session: session.id, agents: ['look'] };
  expect((await client.request('agent.resume', target)).agents).toMatchObject([
    { started: false, reason: 'already running' },
  ]);
  const asked = next(client, 'permission.requested');
  await say('ask look');
  await asked;
  await client.request('chat.interrupt', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
  });
  const before = runner.sent.length;
  await vi.waitFor(
    async () =>
      expect((await client.request('agent.resume', target)).agents).toMatchObject([
        { agent: 'look', started: true },
      ]),
    LONG,
  );
  const own = () => harness.runners.filter((one) => one.opts.agent?.id === agent.id);
  await until(() => (own()[1]?.sent.length ?? 0) > 0, 'the resume');
  expect(runner.sent).toHaveLength(before);
  expect(own()[1]!.resumed).toBe(runner.id);
  expect(own()[1]!.sent[0]!.text).toContain('You were paused');
});

test('agent_list shows an agent whose turn failed as failed', async () => {
  const { client, session, main, runner, status } = await resting();
  runner.report({ type: 'error', message: 'No such model' });
  runner.report({ type: 'turn-end', reason: 'failed' });
  await vi.waitFor(async () => {
    const { items } = await client.request('pending.list', { session: session.id });
    expect(items.map((item) => item.type)).toContain('failed');
  }, LONG);
  expect(await status()).toBe('running');
  const reply = next(client, 'chat.message', (message) => message.role === 'assistant');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: call('agent_list', {}),
  });
  expect((await reply).text).toContain('look research [failed: No such model]');
  expect(main.closed).toBe(false);
});

test('a spec that changed is told by the tool hook, the next message and to the main, once', async () => {
  const booted = await boot();
  const { env, root, client, session, main, server } = booted;
  const folder = join(root, 'specs');
  mkdirSync(folder);
  const cart = (rules: string) => writeFileSync(join(folder, 'cart.md'), `# Cart\n\n${rules}\n`);
  cart('Rules.');
  writeFileSync(
    join(folder, 'rucher-index.yaml'),
    'version: 1\nentries:\n  - path: cart.md\n    description: "Cart"\n    type: feature\n',
  );
  inCarnet(env, (carnet) => carnet.specs.add(session.id, { path: folder }));
  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'hi' });
  expect(main.sent.at(-1)?.text).toContain('- cart (feature): Cart');

  const { agent, runner, hook } = await agentAt(booted, NEAR);
  hook();
  inCarnet(env, (carnet) => carnet.specs.piece(session.id, 'cart', { agent: 'look' }));
  expect(hook()).toBeUndefined();
  cart('New rules.');
  expect(hook()).toContain('Changed in the spec since you read it: cart.');
  expect(hook()).toBeUndefined();

  cart('Newer rules.');
  const sent = runner.sent.length;
  client.close();
  await server.stop();
  const again = await serve(root, env);
  const other = await connectOrSpawn({
    socketPath: again.server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => other.close());
  expect(runner.sent).toHaveLength(sent);
  const message = (text: string) =>
    other.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name: 'look' },
      text,
    });
  await message('go on');
  const resumed = runnerOf(again.harness, agent.id)!;
  await until(() => resumed.sent.length === 1, 'the message');
  expect(resumed.sent[0]!.text).toContain('since you read it: cart.');
  expect(resumed.sent[0]!.text).toContain('go on');
  expect(toolHook(env, again.channel, session.id, agent.id)()).toBeUndefined();
  await message('and then');
  await until(() => resumed.sent.length === 2, 'the next message');
  expect(resumed.sent[1]!.text).toBe('and then');
});

test('a spec change in a message taken back is told again', async () => {
  const booted = await boot();
  const { env, root, client, session } = booted;
  const folder = join(root, 'specs');
  mkdirSync(folder);
  const cart = (rules: string) => writeFileSync(join(folder, 'cart.md'), `# Cart\n\n${rules}\n`);
  cart('Rules.');
  writeFileSync(
    join(folder, 'rucher-index.yaml'),
    'version: 1\nentries:\n  - path: cart.md\n    description: "Cart"\n    type: feature\n',
  );
  inCarnet(env, (carnet) => carnet.specs.add(session.id, { path: folder }));
  const { runner, hook } = await agentAt(booted, NEAR);
  hook();
  inCarnet(env, (carnet) => carnet.specs.piece(session.id, 'cart', { agent: 'look' }));
  const send = (text: string) =>
    client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name: 'look' },
      text,
    });
  // A turn under way, so that the next message waits and can be taken back.
  await send('ask first');
  cart('New rules.');
  runner.holding = true;
  const sent = runner.sent.length;
  await send('go on');
  await until(() => runner.sent.length > sent, 'the message');
  const message = runner.sent.at(-1)!;
  expect(message.text).toContain('since you read it: cart.');
  expect(hook()).toBeUndefined();
  expect(
    await client.request('chat.withdraw', {
      session: session.id,
      agent: 'look',
      messageId: message.id!,
    }),
  ).toEqual({ withdrawn: true });
  expect(hook()).toContain('since you read it: cart.');
});

async function idleAgent(quietMs: number, busyMs: number) {
  const booted = await boot(undefined, undefined, { quietMs, busyMs });
  const { client, session, harness } = booted;
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  await until(() => !!runnerOf(harness, agent.id)?.sent.length, 'the brief');
  const stopped = () => {
    const store = openCarnetStore({ env: booted.env });
    try {
      return store.workspace('shop').agents.byId(agent.id)!.stopped;
    } finally {
      store.close();
    }
  };
  const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  return { ...booted, agent, stopped, rest };
}

test('an agent idle with no hand-in and nothing running is marked down', async () => {
  const { harness, agent, stopped, rest } = await idleAgent(2_000, 60_000);
  await rest(150);
  expect(stopped()).toBeNull();
  await until(() => stopped() !== null, 'the mark');
  expect(stopped()).toMatchObject({ kind: 'down', cause: 'ended its turn without handing in' });
  await until(() => runnerOf(harness, agent.id)!.closed, 'the runner to close');
});

test('one whose command still runs is given the longer delay', async () => {
  const { session, channel, agent, stopped, rest } = await idleAgent(1_000, 4_000);
  const mark = 'idle-busy';
  const child = spawn('sleep', ['30'], { env: { ...process.env, [PROCESS_MARK]: mark } });
  cleanups.push(() => void child.kill('SIGKILL'));
  channel.processStarted(session.id, agent.id, child.pid!, mark);
  await rest(2_000);
  expect(stopped()).toBeNull();
  await until(() => stopped() !== null, 'the mark');
});

test('an agent a person stopped is never told as idle', async () => {
  const { client, session, stopped, rest } = await idleAgent(300, 300);
  await client.request('chat.interrupt', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
  });
  await rest(700);
  expect(stopped()).toMatchObject({ kind: 'paused', cause: 'on request' });
});

test('a message of the user starts a paused agent again', async () => {
  const { client, session, env, harness, agent } = await idleAgent(60_000, 60_000);
  const stopped = () => inCarnet(env, (carnet) => carnet.agents.byId(agent.id)!.stopped);
  await client.request('chat.interrupt', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
  });
  expect(stopped()).toMatchObject({ kind: 'paused', cause: 'on request' });
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'go on',
  });
  const own = () => harness.runners.filter((one) => one.opts.agent?.id === agent.id);
  await until(() => (own()[1]?.sent.length ?? 0) > 1, 'the message');
  expect(own()[1]!.sent.map((input) => input.text)).toEqual([
    expect.stringContaining('You were paused'),
    'go on',
  ]);
  expect(stopped()).toBeNull();
});

const HIGH = { tokens: 250_000, compactAt: 367_000, window: 400_000, autoCompact: true };
const LOW = { ...HIGH, tokens: 50_000 };
const IMPLEMENT_BRIEF =
  'Keep the files you changed, the decisions you made, the checks you ran and their result, and what is left.';

async function handedPair(decider: Decider = roomy) {
  const booted = await boot(undefined, undefined, undefined, decider);
  const { client, session, harness, report } = booted;
  const finish = async (name: string, extra: Record<string, unknown> = {}) => {
    const done = next(client, 'agent.done', (payload) => payload.agent === name);
    await client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name },
      text: call('agent_done', { name, report_path: report(name), ...extra }),
    });
    await done;
  };
  const target = await client.request('agent.create', {
    session: session.id,
    name: 'cache',
    task: 't',
    kind: 'implement',
    mode: 'cold',
    mission: 'Cache carts.',
  });
  await finish('cache');
  await until(() => runnerOf(harness, target.agent.id)!.closed, 'the target to stop');
  const review = await client.request('agent.create', {
    session: session.id,
    name: 'cache-check',
    task: 't',
    kind: 'review',
    target: 'cache',
    mode: 'cold',
    mission: 'Review cache.',
  });
  await finish('cache-check', {
    findings: [{ severity: 'blocking', location: 'cart.ts:3', text: 'never expires' }],
  });
  return { ...booted, finish, target: target.agent, review: review.agent };
}

test('an implement above the soft threshold is compacted once before a round back', async () => {
  const { client, session, harness, target } = await handedPair();
  harness.live = { turnTokens: 0, context: HIGH };
  await client.request('findings.decide', {
    session: session.id,
    agent: 'cache-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  const woken = runnerOf(harness, target.id)!;
  await until(() => woken.sent.some((input) => input.text.includes('never expires')), 'the round');
  expect(woken.compactions).toBe(1);
  expect(woken.sent[0]?.text).toBe(`/compact ${IMPLEMENT_BRIEF}`);
  expect(woken.sent.some((input) => input.text.includes('never expires'))).toBe(true);
});

test('an implement below the soft threshold is not compacted before a round back', async () => {
  const { client, session, harness, target } = await handedPair();
  harness.live = { turnTokens: 0, context: LOW };
  await client.request('findings.decide', {
    session: session.id,
    agent: 'cache-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  const woken = runnerOf(harness, target.id)!;
  await until(() => woken.sent.some((input) => input.text.includes('never expires')), 'the round');
  expect(woken.compactions).toBe(0);
});

test.each(['research', 'plan'] as const)(
  'a %s above the soft threshold is not compacted by a message',
  async (kind) => {
    const { client, session, harness } = await boot();
    const created = await client.request('agent.create', {
      session: session.id,
      name: 'cache',
      task: 't',
      kind,
      mode: 'cold',
      mission: 'Cache carts.',
    });
    await until(() => (runnerOf(harness, created.agent.id)?.sent.length ?? 0) > 0, 'the brief');
    harness.live = { turnTokens: 0, context: HIGH };
    runnerOf(harness, created.agent.id)!.live = harness.live;
    await client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name: 'cache' },
      text: 'Keep going.',
    });
    const runner = runnerOf(harness, created.agent.id)!;
    await until(
      () => runner.sent.some((input) => input.text.includes('Keep going.')),
      'the message',
    );
    expect(runner.compactions).toBe(0);
  },
);

test('a round that joins a running turn does not compact', async () => {
  const { client, session, harness, target } = await handedPair();
  harness.live = { turnTokens: 0, context: HIGH };
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'cache' },
    text: 'open',
  });
  await until(
    () => !!runnerOf(harness, target.id)?.sent.some((input) => input.text === 'open'),
    'open',
  );
  await client.request('findings.decide', {
    session: session.id,
    agent: 'cache-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  const woken = runnerOf(harness, target.id)!;
  await until(() => woken.sent.some((input) => input.text.includes('never expires')), 'the round');
  expect(woken.compactions).toBe(0);
});

test('a size read before the last compaction does not compact again', async () => {
  const { client, session, harness, target, finish } = await handedPair();
  harness.live = { turnTokens: 0, context: HIGH };
  const resume = harness.resume.bind(harness);
  harness.resume = (id, opts) => {
    const runner = resume(id, opts) as FakeRunner;
    runner.compactHeld = true;
    return runner;
  };
  await client.request('findings.decide', {
    session: session.id,
    agent: 'cache-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  const first = runnerOf(harness, target.id)!;
  await until(() => first.compactions === 1, 'the first compaction');
  await until(() => first.sent.some((input) => input.text.includes('never expires')), 'the round');
  // Nothing is read after the compaction: only the size from before it is known.
  first.live = { turnTokens: 0 };
  await first.compactDone();
  await finish('cache');
  await until(() => runnerOf(harness, target.id)!.closed, 'the target to stop');
  await client.request('agent.create', {
    session: session.id,
    name: 'cache-again',
    task: 't',
    kind: 'review',
    target: 'cache',
    mode: 'cold',
    mission: 'Review cache.',
  });
  await finish('cache-again', {
    findings: [{ severity: 'blocking', location: 'cart.ts:3', text: 'still open' }],
  });
  harness.live = { turnTokens: 0 };
  await client.request('findings.decide', {
    session: session.id,
    agent: 'cache-again',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  const woken = runnerOf(harness, target.id)!;
  await until(
    () => woken.sent.some((input) => input.text.includes('still open')),
    'the second round',
  );
  expect(woken.compactions).toBe(0);
});

test('a failed compaction is logged and the round is still read once', async () => {
  const { client, session, harness, target } = await handedPair();
  harness.live = { turnTokens: 0, context: HIGH };
  const start = harness.resume.bind(harness);
  harness.resume = (id, opts) => {
    const runner = start(id, opts);
    runner.compact = () => Promise.reject(new Error('refused'));
    return runner;
  };
  await client.request('findings.decide', {
    session: session.id,
    agent: 'cache-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  const woken = runnerOf(harness, target.id)!;
  await until(() => woken.sent.some((input) => input.text.includes('never expires')), 'the round');
  expect(woken.sent.filter((input) => input.text.includes('never expires'))).toHaveLength(1);
});

test('the compact mark survives a restart', async () => {
  const { root, env, server, client, session, harness, target } = await handedPair();
  harness.live = { turnTokens: 0, context: HIGH };
  harness.slowBoot = true;
  const deciding = client.request('findings.decide', {
    session: session.id,
    agent: 'cache-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  await until(() => runnerOf(harness, target.id)?.booting !== undefined, 'the resume to boot');
  void deciding.catch(() => undefined);
  client.close();
  await server.stop();
  const again = await serve(root, env, undefined, undefined, roomy, {
    turnTokens: 0,
    context: HIGH,
  });
  const client2 = await connectOrSpawn({
    socketPath: again.server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client2.close());
  await until(() => {
    const runner = runnerOf(again.harness, target.id);
    return !!runner && runner.sent.some((input) => input.text.includes('never expires'));
  }, 'the round after restart');
  expect(runnerOf(again.harness, target.id)!.compactions).toBe(1);
});

test('the compact mark survives a wait for room', async () => {
  const room = toggled();
  const { client, session, harness, target } = await handedPair(room.decider);
  room.full = true;
  harness.live = { turnTokens: 0, context: HIGH };
  await client.request('findings.decide', {
    session: session.id,
    agent: 'cache-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  await until(async () => {
    const listed = await client.request('agent.list', { session: session.id });
    return (listed.agents.find((agent) => agent.name === 'cache')?.note ?? '').includes(
      'waiting for room',
    );
  }, 'the wait for room');
  room.full = false;
  await until(() => {
    const woken = runnerOf(harness, target.id);
    return !!woken && woken.sent.some((input) => input.text.includes('never expires'));
  }, 'the round after room');
  expect(runnerOf(harness, target.id)!.compactions).toBe(1);
});

test('a review promoted to implement above the soft threshold is compacted with the review brief', async () => {
  const { client, session, harness, report } = await boot();
  const finish = async (name: string, extra: Record<string, unknown> = {}) => {
    const done = next(client, 'agent.done', (payload) => payload.agent === name);
    await client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name },
      text: call('agent_done', { name, report_path: report(name), ...extra }),
    });
    await done;
  };
  await client.request('agent.create', {
    session: session.id,
    name: 'cache',
    task: 't',
    kind: 'implement',
    mode: 'cold',
    mission: 'Cache carts.',
  });
  await finish('cache');
  const review = await client.request('agent.create', {
    session: session.id,
    name: 'cache-check',
    task: 't',
    kind: 'review',
    target: 'cache',
    mode: 'cold',
    mission: 'Review cache.',
  });
  await finish('cache-check', {
    findings: [{ severity: 'blocking', text: 'never expires' }],
  });
  await client.request('findings.decide', {
    session: session.id,
    agent: 'cache-check',
    decisions: [{ n: 1, decision: 'promoted' }],
  });
  harness.live = { turnTokens: 0, context: HIGH };
  await client.request('agent.promote', {
    session: session.id,
    agent: 'cache-check',
    kind: 'implement',
  });
  await until(() => {
    const woken = runnerOf(harness, review.agent.id);
    return !!woken && woken.sent.some((input) => input.text.includes('You are now an implement'));
  }, 'the promotion');
  const woken = runnerOf(harness, review.agent.id)!;
  expect(woken.compactions).toBe(1);
  expect(woken.sent[0]?.text).toBe(
    '/compact Keep the findings with file:line, and what you already ruled out.',
  );
});

const round = (pair: Awaited<ReturnType<typeof handedPair>>) =>
  pair.client.request('findings.decide', {
    session: pair.session.id,
    agent: 'cache-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });

const rounds = (runner: FakeRunner) =>
  runner.sent.filter((input) => input.text.includes('never expires'));

const held = (harness: ReturnType<typeof fakeHarness>) => {
  const resume = harness.resume.bind(harness);
  harness.resume = (id, opts) => {
    const runner = resume(id, opts) as FakeRunner;
    runner.compactHeld = true;
    return runner;
  };
  return () => (harness.resume = resume);
};

const readRounds = (harness: ReturnType<typeof fakeHarness>, agent: number) =>
  harness.runners
    .filter((runner) => runner.opts.agent?.id === agent)
    .flatMap((runner) => runner.taken)
    .filter((input) => input.text.includes('never expires'));

test('a round sent behind its compaction is read once, after it failed', async () => {
  const pair = await handedPair();
  const { harness, target } = pair;
  harness.live = { turnTokens: 0, context: HIGH };
  held(harness);
  await round(pair);
  const woken = runnerOf(harness, target.id)!;
  await until(() => rounds(woken).length === 1, 'the round');
  expect(woken.compactions).toBe(1);
  expect(readRounds(harness, target.id)).toHaveLength(0);
  await woken.compactFails('out of room');
  await until(() => readRounds(harness, target.id).length === 1, 'the round to be read');
});

test('a pause during the compaction takes the round back, read once after', async () => {
  const pair = await handedPair();
  const { client, session, harness, target } = pair;
  harness.live = { turnTokens: 0, context: HIGH };
  const release = held(harness);
  await round(pair);
  const first = runnerOf(harness, target.id)!;
  await until(() => rounds(first).length === 1, 'the round');
  release();
  harness.live = { turnTokens: 0, context: LOW };
  await client.request('agent.pause', { session: session.id, agents: ['cache'] });
  await until(() => first.closed, 'the pause');
  await client.request('agent.resume', { session: session.id, agents: ['cache'] });
  await until(() => readRounds(harness, target.id).length === 1, 'the round to be read');
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(readRounds(harness, target.id)).toHaveLength(1);
});

test('a process that dies during the compaction leaves the round to the next', async () => {
  const pair = await handedPair();
  const { client, session, harness, target } = pair;
  harness.live = { turnTokens: 0, context: HIGH };
  const release = held(harness);
  await round(pair);
  const first = runnerOf(harness, target.id)!;
  await until(() => rounds(first).length === 1, 'the round');
  release();
  harness.live = { turnTokens: 0, context: LOW };
  first.die();
  await until(async () => {
    const listed = await client.request('agent.list', { session: session.id });
    return !!listed.agents.find((agent) => agent.name === 'cache')?.stopped;
  }, 'the death');
  await client.request('agent.resume', { session: session.id, agents: ['cache'] });
  await until(() => readRounds(harness, target.id).length === 1, 'the round to be read');
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(readRounds(harness, target.id)).toHaveLength(1);
});

test('a message sent while the size is read keeps the round from compacting', async () => {
  const pair = await handedPair();
  const { client, session, harness, target, finish } = pair;
  await client.request('agent.create', {
    session: session.id,
    name: 'cache-again',
    task: 't',
    kind: 'review',
    target: 'cache',
    mode: 'cold',
    mission: 'Review cache.',
  });
  await finish('cache-again', { findings: [{ severity: 'blocking', text: 'wrong total' }] });
  const idle = next(
    client,
    'agent.status',
    (payload) => payload.agent === 'cache' && payload.activity === 'idle',
  );
  await round(pair);
  await idle;
  const live = runnerOf(harness, target.id)!;
  live.live = { turnTokens: 0, context: HIGH };
  let release!: () => void;
  live.usageGate = new Promise((resolve) => (release = resolve));
  const deciding = client.request('findings.decide', {
    session: session.id,
    agent: 'cache-again',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const chat = client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'cache' },
    text: 'ask hold',
  });
  await until(() => live.sent.some((input) => input.text === 'ask hold'), 'the message');
  release();
  await Promise.all([chat, deciding]);
  await until(() => live.sent.some((input) => input.text.includes('wrong total')), 'the round');
  expect(live.compactions).toBe(0);
});

// Its next resumed process dies as its size is being read.
async function dieReading(
  { harness, target }: Awaited<ReturnType<typeof handedPair>>,
  start: () => Promise<unknown>,
) {
  const before = harness.runners.length;
  let release!: () => void;
  harness.usageGate = new Promise((resolve) => (release = resolve));
  const started = start().catch(() => undefined);
  await until(() => harness.runners.length > before, 'the resume');
  const runner = runnerOf(harness, target.id)!;
  await new Promise((resolve) => setTimeout(resolve, 50));
  delete harness.usageGate;
  runner.die();
  await new Promise((resolve) => setTimeout(resolve, 50));
  release();
  await started;
  expect(rounds(runner)).toHaveLength(0);
}

const resumeCache = ({ client, session }: Awaited<ReturnType<typeof handedPair>>) =>
  client.request('agent.resume', { session: session.id, agents: ['cache'] });

async function readOnce({ harness, target }: Awaited<ReturnType<typeof handedPair>>) {
  await until(() => readRounds(harness, target.id).length === 1, 'the round to be read');
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(readRounds(harness, target.id)).toHaveLength(1);
}

test('a runner that dies while its size is read leaves the round to the next', async () => {
  const pair = await handedPair();
  pair.harness.live = { turnTokens: 0, context: HIGH };
  await dieReading(pair, () => round(pair));
  await dieReading(pair, () => resumeCache(pair));
  await resumeCache(pair);
  await readOnce(pair);
});

// Its harness refuses to resume it until the returned call.
function refusing(harness: ReturnType<typeof fakeHarness>) {
  const resume = harness.resume.bind(harness);
  const refused = { count: 0, end: () => void (harness.resume = resume) };
  harness.resume = () => {
    refused.count += 1;
    throw new Error('no binary');
  };
  return refused;
}

test('a round whose resume fails to start goes with the next one', async () => {
  const pair = await handedPair();
  pair.harness.live = { turnTokens: 0, context: HIGH };
  const refused = refusing(pair.harness);
  await round(pair).catch(() => undefined);
  await until(() => refused.count === 1, 'the failed resume');
  await resumeCache(pair).catch(() => undefined);
  await until(() => refused.count === 2, 'the second failed resume');
  refused.end();
  await resumeCache(pair);
  await readOnce(pair);
});

test('a round whose resume fails to start survives a server restart', async () => {
  const pair = await handedPair();
  const { root, env, server, client, session } = pair;
  const refused = refusing(pair.harness);
  await round(pair).catch(() => undefined);
  await until(() => refused.count === 1, 'the failed resume');
  client.close();
  await server.stop();
  const again = await serve(root, env);
  const client2 = await connectOrSpawn({
    socketPath: again.server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client2.close());
  await client2.request('session.resume', { session: session.id });
  await client2.request('agent.resume', { session: session.id, agents: ['cache'] });
  await readOnce({ ...pair, harness: again.harness });
});

test('a round that waited for room, then fails to start, goes with the next one', async () => {
  const room = toggled();
  const pair = await handedPair(room.decider);
  const refused = refusing(pair.harness);
  room.full = true;
  await round(pair).catch(() => undefined);
  room.full = false;
  await until(async () => {
    await pair.client.request('server.status', {});
    return refused.count === 1;
  }, 'the failed resume');
  refused.end();
  await resumeCache(pair);
  await readOnce(pair);
});

test('a death in the compaction then one in the size reading keep the round', async () => {
  const pair = await handedPair();
  const { client, session, harness, target } = pair;
  harness.live = { turnTokens: 0, context: HIGH };
  const release = held(harness);
  await round(pair);
  const first = runnerOf(harness, target.id)!;
  await until(() => rounds(first).length === 1, 'the round');
  release();
  first.die();
  await until(async () => {
    const listed = await client.request('agent.list', { session: session.id });
    return !!listed.agents.find((agent) => agent.name === 'cache')?.stopped;
  }, 'the death');
  await dieReading(pair, () => resumeCache(pair));
  await resumeCache(pair);
  await until(() => readRounds(harness, target.id).length === 1, 'the round to be read');
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(readRounds(harness, target.id)).toHaveLength(1);
});

test('a restart after two deaths in a row still sends the round', async () => {
  const pair = await handedPair();
  const { root, env, server, client, session, harness, target } = pair;
  harness.live = { turnTokens: 0, context: HIGH };
  await dieReading(pair, () => round(pair));
  await dieReading(pair, () => resumeCache(pair));
  client.close();
  await server.stop();
  const again = await serve(root, env);
  const client2 = await connectOrSpawn({
    socketPath: again.server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client2.close());
  await client2.request('session.resume', { session: session.id });
  await client2.request('agent.resume', { session: session.id, agents: ['cache'] });
  await readOnce({ ...pair, harness: again.harness, target });
});

test('an idle runner still live is compacted before a round back', async () => {
  const pair = await handedPair();
  const { client, session, harness, target, finish } = pair;
  await client.request('agent.create', {
    session: session.id,
    name: 'cache-again',
    task: 't',
    kind: 'review',
    target: 'cache',
    mode: 'cold',
    mission: 'Review cache.',
  });
  await finish('cache-again', { findings: [{ severity: 'blocking', text: 'wrong total' }] });
  const idle = next(
    client,
    'agent.status',
    (payload) => payload.agent === 'cache' && payload.activity === 'idle',
  );
  await round(pair);
  await idle;
  const live = runnerOf(harness, target.id)!;
  expect(live.closed).toBe(false);
  live.live = { turnTokens: 0, context: HIGH };
  await client.request('findings.decide', {
    session: session.id,
    agent: 'cache-again',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  await until(() => live.sent.some((input) => input.text.includes('wrong total')), 'the round');
  expect(live.compactions).toBe(1);
});

test('a resumed runner with no gauge yet goes by the last size it held', async () => {
  const booted = await boot();
  const { client, session, harness, report } = booted;
  harness.live = { turnTokens: 0, context: HIGH };
  const finish = async (name: string, extra: Record<string, unknown> = {}) => {
    const done = next(client, 'agent.done', (payload) => payload.agent === name);
    await client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name },
      text: call('agent_done', { name, report_path: report(name), ...extra }),
    });
    await done;
  };
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'cache',
    task: 't',
    kind: 'implement',
    mode: 'cold',
    mission: 'Cache carts.',
  });
  await finish('cache');
  await until(() => runnerOf(harness, agent.id)!.closed, 'the target to stop');
  harness.live = { turnTokens: 0 };
  await client.request('agent.create', {
    session: session.id,
    name: 'cache-check',
    task: 't',
    kind: 'review',
    target: 'cache',
    mode: 'cold',
    mission: 'Review cache.',
  });
  await finish('cache-check', { findings: [{ severity: 'blocking', text: 'never expires' }] });
  await client.request('findings.decide', {
    session: session.id,
    agent: 'cache-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  const woken = runnerOf(harness, agent.id)!;
  await until(() => rounds(woken).length === 1, 'the round');
  expect(woken.compactions).toBe(1);
});

test('a size held before a compaction is unknown once the runner stops', async () => {
  const pair = await handedPair();
  const { client, session, main, harness, target } = pair;
  const listedTokens = async () => {
    const { sessions } = await client.request('session.list', { workspace: 'shop' });
    return sessions.find((entry) => entry.id === session.id)!.contextTokens;
  };
  main.report({ type: 'context', ...HIGH });
  await until(async () => (await listedTokens()) === HIGH.tokens, "the main's size");
  main.report({ type: 'compacted', id: 'main-compaction', trigger: 'manual' });
  await until(async () => (await listedTokens()) === null, "the main's size to be unknown");

  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'cache' },
    text: 'ask hello',
  });
  await until(() => !!runnerOf(harness, target.id)?.sent.length, 'the message');
  const first = runnerOf(harness, target.id)!;
  const measured = next(client, 'context', (payload) => payload.agent === 'cache');
  first.report({ type: 'context', ...HIGH });
  await measured;
  const compacted = next(
    client,
    'chat.message',
    (payload) => payload.agent === 'cache' && payload.messageId === 'agent-compaction',
  );
  first.report({ type: 'compacted', id: 'agent-compaction', trigger: 'auto' });
  await compacted;
  const { runners } = await client.request('state.snapshot', { workspace: 'shop' });
  expect(runners.find((info) => info.agent === 'cache')).not.toHaveProperty('context');
  await client.request('chat.interrupt', {
    session: session.id,
    target: { to: 'agent', name: 'cache' },
  });
  await until(() => first.closed, 'the runner to stop');
  await round(pair);
  const woken = runnerOf(harness, target.id)!;
  await until(() => rounds(woken).length === 1, 'the round');
  expect(woken).not.toBe(first);
  expect(woken.compactions).toBe(0);
});

async function forking(context: typeof HIGH, prepare?: (runner: FakeRunner) => void) {
  const booted = await boot();
  const { client, session, harness, main } = booted;
  const replied = next(client, 'chat.message', (payload) => payload.agent === undefined);
  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'hi' });
  await replied;
  harness.live = { turnTokens: 0, context };
  const start = harness.fork!.bind(harness);
  harness.fork = (parent, opts) => {
    const runner = start(parent, opts) as FakeRunner;
    prepare?.(runner);
    return runner;
  };
  const fork = async (mission = 'Find where carts expire.') => {
    const { agent } = await client.request('agent.create', {
      session: session.id,
      name: 'look',
      task: 't',
      kind: 'research',
      mode: 'fork',
      mission,
    });
    return agent;
  };
  return { ...booted, main, fork };
}

const RESEARCH_BRIEF = 'Keep what is established, with its source, and what is left to check.';
const isBrief = (input: RunnerInput) => input.text.includes('`agent_brief`');

test('a fork above the soft threshold is compacted before its first message', async () => {
  const { env, harness, fork } = await forking(HIGH);
  const agent = await fork();
  await until(() => !!runnerOf(harness, agent.id)?.sent.some(isBrief), 'the brief');
  const runner = runnerOf(harness, agent.id)!;
  expect(runner.compactions).toBe(1);
  expect(runner.sent[0]?.text).toBe(`/compact Find where carts expire.\n\n${RESEARCH_BRIEF}`);
  expect(isBrief(runner.sent[1]!)).toBe(true);
  expect(inCarnet(env, (carnet) => carnet.events.compactions(agent.id))).toBe(0);
});

test('a mission too long for the focus is cut', async () => {
  const { harness, fork } = await forking(HIGH);
  const agent = await fork('x'.repeat(3000));
  await until(() => !!runnerOf(harness, agent.id)?.sent.some(isBrief), 'the brief');
  expect(runnerOf(harness, agent.id)!.sent[0]?.text).toBe(
    `/compact ${'x'.repeat(2000)}…\n\n${RESEARCH_BRIEF}`,
  );
});

test("a fork's compaction at its start is not one that lost its work", async () => {
  const { env, client, session, harness, fork } = await forking(
    HIGH,
    (runner) => (runner.compactHeld = true),
  );
  const agent = await fork();
  await until(() => !!runnerOf(harness, agent.id)?.sent.some(isBrief), 'the brief');
  const ref = () => inCarnet(env, (carnet) => carnet.agents.byId(agent.id)!.harnessRef);
  expect(ref()).toBeNull();
  const { messages } = await client.request('chat.history', {
    session: session.id,
    agent: 'look',
  });
  expect(messages.length).toBeGreaterThan(0);
  await runnerOf(harness, agent.id)!.compactDone();
  await until(() => runnerOf(harness, agent.id)!.taken.some(isBrief), 'the brief read');
  expect(ref()).toBe(runnerOf(harness, agent.id)!.id);
  expect(inCarnet(env, (carnet) => carnet.events.compactions(agent.id))).toBe(0);
});

test('a fork below the soft threshold is not compacted', async () => {
  const { harness, fork } = await forking(LOW);
  const agent = await fork();
  await until(() => !!runnerOf(harness, agent.id)?.sent.some(isBrief), 'the brief');
  expect(runnerOf(harness, agent.id)!.compactions).toBe(0);
});

test('a cold agent above the soft threshold is not compacted at its start', async () => {
  const { client, session, harness } = await boot();
  harness.live = { turnTokens: 0, context: HIGH };
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  await until(() => (runnerOf(harness, agent.id)?.sent.length ?? 0) > 0, 'the brief');
  expect(runnerOf(harness, agent.id)!.compactions).toBe(0);
});

test("a fork waiting for the main's turn to end is compacted when it starts", async () => {
  const { client, session, harness, main, fork } = await forking(HIGH);
  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'open' });
  await until(() => main.sent.some((input) => input.text === 'open'), 'the turn');
  const agent = await fork();
  expect(runnerOf(harness, agent.id)).toBeUndefined();
  await client.request('chat.interrupt', { session: session.id, target: { to: 'main' } });
  await until(() => !!runnerOf(harness, agent.id)?.sent.some(isBrief), 'the brief');
  expect(runnerOf(harness, agent.id)!.compactions).toBe(1);
});

test('a fork whose compaction fails is still sent its brief', async () => {
  const { env, harness, fork } = await forking(HIGH, (runner) => {
    runner.compact = () => Promise.reject(new Error('refused'));
  });
  const agent = await fork();
  await until(() => !!runnerOf(harness, agent.id)?.sent.some(isBrief), 'the brief');
  expect(runnerOf(harness, agent.id)!.sent.filter(isBrief)).toHaveLength(1);
  expect(inCarnet(env, (carnet) => carnet.agents.byId(agent.id)!.harnessRef)).toBe(
    runnerOf(harness, agent.id)!.id,
  );
});

test('a fork stopped during its compaction starts again with its brief', async () => {
  const { client, session, harness, fork } = await forking(
    HIGH,
    (runner) => (runner.compactHeld = true),
  );
  const agent = await fork();
  await until(() => !!runnerOf(harness, agent.id)?.sent.some(isBrief), 'the brief');
  const first = runnerOf(harness, agent.id)!;
  await client.request('chat.interrupt', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
  });
  await until(() => first.closed, 'the runner to close');
  harness.live = { turnTokens: 0, context: LOW };
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'go on',
  });
  await until(
    () => !!runnerOf(harness, agent.id)?.sent.some((input) => input.text === 'go on'),
    'the message',
  );
  const again = runnerOf(harness, agent.id)!;
  expect(again).not.toBe(first);
  expect(again.resumed).toBeUndefined();
  expect(again.sent.some(isBrief)).toBe(true);
});

async function briefedAgain(
  booted: Pick<Awaited<ReturnType<typeof boot>>, 'client' | 'session' | 'harness'>,
  agent: number,
  first: FakeRunner,
) {
  const { client, session, harness } = booted;
  harness.live = { turnTokens: 0, context: LOW };
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'go on',
  });
  await until(
    () => !!runnerOf(harness, agent)?.sent.some((input) => input.text === 'go on'),
    'the message',
  );
  const again = runnerOf(harness, agent)!;
  expect(again).not.toBe(first);
  expect(again.resumed).toBeUndefined();
  // Forked again, or cold when the main has no conversation to fork: briefed either way.
  const briefs = again.sent.filter((one) => isBrief(one) || one.text.includes('# Brief of look'));
  expect(briefs).toHaveLength(1);
}

test('a fork whose server is killed during its compaction is briefed again', async () => {
  const booted = await forking(HIGH, (runner) => (runner.compactHeld = true));
  const { env, root, server, client, session, harness, fork } = booted;
  const agent = await fork();
  await until(() => !!runnerOf(harness, agent.id)?.sent.some(isBrief), 'the brief');
  const left = inCarnet(env, (carnet) => carnet.agents.byId(agent.id)!.harnessRef);
  client.close();
  await server.stop();
  // A killed server runs no cleanup: the row stays as it was.
  inCarnet(env, (carnet) => carnet.agents.setHarnessRef(agent.id, left));
  const again = await serve(root, env);
  const client2 = await connectOrSpawn({
    socketPath: again.server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client2.close());
  await client2.request('session.resume', { session: session.id });
  await briefedAgain(
    { client: client2, session, harness: again.harness },
    agent.id,
    runnerOf(harness, agent.id)!,
  );
});

test('a fork whose process dies with a failed turn during its compaction is briefed again', async () => {
  let forks = 0;
  const booted = await forking(HIGH, (runner) => {
    if (forks++ === 0) runner.booting = [];
  });
  const agent = await booted.fork();
  await until(() => !!runnerOf(booted.harness, agent.id)?.sent.some(isBrief), 'the brief');
  const first = runnerOf(booted.harness, agent.id)!;
  await first.boot('lost');
  await pause();
  await briefedAgain(booted, agent.id, first);
});

test('a fork stopped before it read its brief is briefed again', async () => {
  const booted = await forking(HIGH, (runner) => {
    runner.compactHeld = true;
    runner.mute = true;
  });
  const { client, session, harness, fork } = booted;
  const agent = await fork();
  await until(() => !!runnerOf(harness, agent.id)?.sent.some(isBrief), 'the brief');
  const first = runnerOf(harness, agent.id)!;
  await first.compactDone();
  await pause();
  await client.request('chat.interrupt', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
  });
  await until(() => first.closed, 'the runner to close');
  await briefedAgain(booted, agent.id, first);
});

test('a fork that waits for room is compacted and briefed once when it starts', async () => {
  const room = toggled();
  const { client, session, harness, main } = await boot(
    undefined,
    undefined,
    undefined,
    room.decider,
  );
  const replied = next(client, 'chat.message', (payload) => payload.agent === undefined);
  await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'hi' });
  await replied;
  expect(main.sent).toHaveLength(1);
  harness.live = { turnTokens: 0, context: HIGH };
  room.full = true;
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'fork',
    mission: 'Find where carts expire.',
  });
  expect(runnerOf(harness, agent.id)).toBeUndefined();
  room.full = false;
  await until(() => !!runnerOf(harness, agent.id)?.sent.some(isBrief), 'the brief');
  expect(runnerOf(harness, agent.id)!.compactions).toBe(1);
  expect(runnerOf(harness, agent.id)!.sent.filter(isBrief)).toHaveLength(1);
});
