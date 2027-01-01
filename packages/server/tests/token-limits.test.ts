import { randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import {
  type Carnet,
  createWorkspace,
  globalConfigPath,
  limitType,
  openCarnetStore,
  prepareServerNew,
  harnessDialect,
  registerHarness,
} from '@rucher/core';
import type { RunnerInput } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import {
  COMMAND_MARK,
  createMachineMonitor,
  databasePath,
  type MachineMonitor,
  PROCESS_MARK,
  rucherPaths,
} from '@rucher/system';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';
import { until } from './until.ts';

const cleanups: (() => Promise<void> | void)[] = [];

// Whether a report wakes its session, which reads it and so closes its agent.
let woken = false;

afterEach(async () => {
  woken = false;
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function home(points = 8) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-limit-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  mkdirSync(join(root, 'repos', 'shop-api'), { recursive: true });
  createWorkspace('shop', { repos: [join(root, 'repos', 'shop-api')], env });
  const config = globalConfigPath(rucherPaths(env).config);
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, JSON.stringify({ machine: { points } }));
  return { root, env };
}

function inCarnet<T>(env: NodeJS.ProcessEnv, run: (carnet: Carnet) => T): T {
  const store = openCarnetStore({ env });
  try {
    return run(store.workspace('shop'));
  } finally {
    store.close();
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

const NOON = Date.parse('2027-03-02T12:00:00.000Z');

function clock() {
  let at = NOON;
  return {
    now: () => new Date(at++),
    later: (ms: number) => (at += ms),
    in: (hours: number) => new Date(at + hours * 3_600_000).toISOString(),
  };
}

type FakeHarness = ReturnType<typeof fakeHarness>;

// What each name stands for, the default being an Opus.
function listModels(harness: FakeHarness): void {
  harness.models = () =>
    Promise.resolve([
      { id: 'default', default: true, resolved: 'claude-opus-4-1' },
      { id: 'sonnet', resolved: 'claude-sonnet-4-5' },
      { id: 'haiku', resolved: 'claude-haiku-4-5' },
      { id: 'fast' },
    ]);
}

async function serve(
  time = clock(),
  { root, env } = home(),
  sessions = ['cart', 'billing'],
  others: FakeHarness[] = [],
  machine?: MachineMonitor,
) {
  const harness = fakeHarness();
  listModels(harness);
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => harness,
    otherHarnesses: () => others,
    ...(machine ? { machine } : {}),
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    ...(woken ? { wakeDelayMs: 200 } : {}),
    closeTimeoutMs: 1_000,
    aliveMs: 30,
    clock: time.now,
    log: { path: join(root, 'server.log'), write: () => undefined },
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await server.stop();
  };
  cleanups.unshift(stop);
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const told: string[] = [];
  client.on('attention', ({ body }) => told.push(body));
  await client.request('state.subscribe', {});
  const ids = inCarnet(env, (carnet) =>
    sessions.map(
      (name) =>
        carnet.sessions.byName(name)?.id ??
        prepareServerNew(carnet, { kind: 'active', name, harness: 'claude-code', env }).session.id,
    ),
  );
  const agent = (name: string, session = ids[0]!) =>
    inCarnet(env, (carnet) => carnet.agents.require(session, name));
  const runners = (name: string, session = ids[0]!) => {
    const { id } = agent(name, session);
    return harness.runners.filter((one) => one.opts.agent?.id === id);
  };
  const create = (name: string, session = ids[0]!, model?: string, kind = 'research') =>
    client.request('agent.create', {
      session,
      name,
      task: `Look at ${name}`,
      kind,
      mode: 'cold',
      mission: 'Look.',
      ...(model ? { model } : {}),
    });
  // Briefed, then left in a turn.
  const launch = async (name: string, session = ids[0]!, model?: string) => {
    await create(name, session, model);
    await until(() => (runners(name, session)[0]?.sent.length ?? 0) > 0, `${name} briefed`);
    await client.request('chat.send', { session, target: { to: 'agent', name }, text: 'open' });
    return runners(name, session)[0]!;
  };
  const asked = async (session = ids[0]!) =>
    (await client.request('pending.list', { session })).items.filter((item) =>
      item.id.startsWith('limit:'),
    );
  const say = (name: string, text: string) =>
    client.request('chat.send', {
      session: ids[0]!,
      target: { to: 'agent', name },
      text,
      messageId: randomUUID(),
    });
  const resume = (name: string, force = false) =>
    client.request('agent.resume', { session: ids[0]!, agents: [name], force });
  const offered = async (name: string) => {
    const { workspaces } = await client.request('state.snapshot', {});
    const agents = workspaces[0]!.sessions.flatMap((view) => view.agents);
    return agents.find((one) => one.name === name)?.forceStart?.question;
  };
  const report = (name: string) => {
    const path = join(root, `${name}.md`);
    writeFileSync(path, '## For the main\n\n- done\n');
    return path;
  };
  const done = (name: string, extra: object = {}) =>
    `call agent_done ${JSON.stringify({ name, report_path: report(name), ...extra })}`;
  // Launched, its report handed in, its process gone.
  const handedIn = async (name: string, extra: object = {}, kind?: string) => {
    await create(name, ids[0], undefined, kind);
    await until(() => (runners(name)[0]?.sent.length ?? 0) > 0, `${name} briefed`);
    await say(name, done(name, extra));
    await until(() => runners(name)[0]!.closed, `${name} handed in`);
  };
  // Another agent hits the limit, which is how one at rest learns of it.
  const limited = async () => {
    const other = await launch('other');
    other.outOfTokens();
    await until(() => paused(agent('other').note) === true, 'other paused');
  };
  return {
    root,
    env,
    client,
    harness,
    ids,
    time,
    told,
    agent,
    runners,
    create,
    launch,
    asked,
    stop,
    say,
    resume,
    offered,
    done,
    handedIn,
    limited,
    sessions,
  };
}

type Served = Awaited<ReturnType<typeof serve>>;

// The next server, with its sessions open.
async function restart({ stop, time, root, env, sessions }: Served): Promise<Served> {
  await stop();
  const next = await serve(time, { root, env }, sessions);
  for (const session of next.ids) await next.client.request('session.resume', { session });
  return next;
}

const paused = (note: string | null | undefined) => note?.startsWith('paused: out of tokens');

test('near, far and unknown, from the time left', () => {
  const now = new Date(NOON);
  const at = (hours: number, ms = 0) => new Date(NOON + hours * 3_600_000 + ms).toISOString();
  expect(limitType(at(2), now, 5)).toBe('near');
  expect(limitType(at(5), now, 5)).toBe('near');
  expect(limitType(at(5, 1), now, 5)).toBe('far');
  expect(limitType(at(30), now, 5)).toBe('far');
  expect(limitType(null, now, 5)).toBe('unknown');
});

test('agents of two sessions hit it: one question, one notice, nothing new starts', async () => {
  const s = await serve();
  const [cart, billing] = s.ids as [string, string];
  const cache = await s.launch('cache', cart);
  const invoice = await s.launch('invoice', billing);
  const back = s.time.in(2);

  cache.outOfTokens({ until: back });
  invoice.outOfTokens({ until: back });

  await until(() => paused(s.agent('invoice', billing).note) === true, 'invoice paused');
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');
  expect(s.agent('cache').stopped?.kind).toBe('paused');
  await expect.poll(async () => (await s.asked(billing)).length).toBe(1);
  const [question] = await s.asked(cart);
  expect((await s.asked(billing))[0]!.id).toBe(question!.id);
  expect(question!.text).toContain('Back soon');
  expect(question!.options.map((one) => [one.id, one.recommended])).toEqual([
    ['limit:wait', true],
    ['limit:nothing', false],
    ['limit:substitute', false],
  ]);
  expect(s.told).toEqual(['Claude Code is out of tokens']);

  const started = s.harness.runners.length;
  await s.create('search', cart);
  await s.client.request('chat.send', {
    session: cart,
    target: { to: 'agent', name: 'cache' },
    text: 'and the tests',
  });
  await settle();
  expect(s.harness.runners.length).toBe(started);
  expect(paused(s.agent('search').note)).toBe(true);
  expect(s.told).toHaveLength(1);
});

test('no answer: nothing moves; answered later, a person resumes by hand', async () => {
  const s = await serve();
  const [cart] = s.ids as [string];
  const cache = await s.launch('cache');

  cache.outOfTokens();
  await expect.poll(async () => (await s.asked()).length).toBe(1);
  const [question] = await s.asked();
  expect(question!.options[0]!.recommended).toBe(true);
  s.time.later(48 * 3_600_000);
  await settle();
  expect(s.runners('cache')).toHaveLength(1);
  expect(await s.asked()).toHaveLength(1);

  await s.client.request('pending.reply', {
    session: cart,
    item: question!.id,
    option: 'limit:nothing',
  });
  expect(await s.asked()).toEqual([]);
  await settle();
  expect(s.runners('cache')).toHaveLength(1);

  await s.client.request('agent.resume', { session: cart, agents: ['cache'] });
  await until(() => s.runners('cache').length === 2, 'cache resumed');
  const resumed = s.runners('cache')[1]!;
  expect(resumed.sent[0]!.text).toContain('the account was out of tokens');
  // Its turn went well: the tokens are back.
  await s.create('after');
  await until(() => (s.runners('after')[0]?.sent.length ?? 0) > 0, 'after briefed');
});

test('a limit on one model leaves the agents on other models', async () => {
  const s = await serve();
  const [cart] = s.ids as [string];
  const big = await s.launch('big', cart, 'opus');
  const small = await s.launch('small', cart, 'sonnet');

  big.outOfTokens({ models: ['opus'], until: s.time.in(30) });
  await until(() => paused(s.agent('big').note) === true, 'big paused');
  expect(s.agent('small').stopped).toBeFalsy();
  expect(small.closed).toBe(false);
  await s.create('other', cart, 'sonnet');
  await until(() => (s.runners('other')[0]?.sent.length ?? 0) > 0, 'other briefed');
  const [question] = await s.asked();
  expect(question!.title).toBe('Claude Code is out of tokens for opus');
  expect(question!.text).toContain('Paused: big.');
});

test('a restart while asking keeps the question, the pause and the messages', async () => {
  const first = await serve();
  const [cart] = first.ids as [string];
  const cache = await first.launch('cache');
  cache.outOfTokens();
  await until(() => paused(first.agent('cache').note) === true, 'cache paused');
  await first.client.request('chat.send', {
    session: cart,
    target: { to: 'agent', name: 'cache' },
    text: 'and the tests',
  });
  const [question] = await first.asked();
  await first.stop();

  const next = await serve(first.time, { root: first.root, env: first.env });
  await next.client.request('session.resume', { session: cart });
  await settle();
  expect(next.harness.runners.filter((one) => one.opts.agent)).toEqual([]);
  expect((await next.asked()).map((item) => item.id)).toEqual([question!.id]);
  expect(next.agent('cache').stopped?.kind).toBe('paused');
  expect(next.told).toEqual([]);

  await next.client.request('agent.resume', { session: cart, agents: ['cache'] });
  await until(() => next.runners('cache').length === 1, 'cache resumed');
  await until(() => next.runners('cache')[0]!.sent.length === 2, 'message sent');
  expect(next.runners('cache')[0]!.sent[1]!.text).toBe('and the tests');
});

test('the session keeps its queue, and its turn is no failure', async () => {
  const s = await serve();
  const [cart] = s.ids as [string];
  const say = (text: string) =>
    s.client.request('chat.send', { session: cart, target: { to: 'main' }, text });
  await s.client.request('session.resume', { session: cart });
  await say('open');
  const main = s.harness.runners.findLast((one) => !one.opts.agent)!;
  await say('then this');

  main.outOfTokens({ until: s.time.in(1) });
  await expect.poll(async () => (await s.asked()).length).toBe(1);
  await settle();
  expect(main.sent.map((input) => input.text)).not.toContain('then this');
  const queued = inCarnet(s.env, (carnet) => carnet.queue.list(cart));
  expect(queued.map((row) => row.text)).toEqual(['then this']);
});

test('once the time has passed, new agents start and the paused one waits', async () => {
  const s = await serve();
  const [cart] = s.ids as [string];
  const cache = await s.launch('cache');
  cache.outOfTokens({ until: s.time.in(1) });
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');
  s.time.later(2 * 3_600_000);
  await s.create('after', cart);
  await until(() => (s.runners('after')[0]?.sent.length ?? 0) > 0, 'after briefed');
  expect(s.runners('cache')).toHaveLength(1);
});

const sentTo = (s: Served, name: string) =>
  s.runners(name).flatMap((runner) => runner.sent.map((input) => input.text));

const restarts: [string, (s: Served) => Promise<Served>][] = [
  ['', (s) => Promise.resolve(s)],
  [' after a restart', restart],
];

test.each(restarts)('refused on its closing line, an agent still ends%s', async (_, then) => {
  const first = await serve();
  const cache = await first.launch('cache');
  await first.say('cache', `${first.done('cache')}\nstay`);
  await until(() => !!first.agent('cache').pendingStatus, 'handed in');
  cache.outOfTokens();
  await until(() => first.agent('cache').status === 'review', 'the end');
  await until(() => cache.closed, 'the process gone');
  const s = await then(first);
  expect(s.agent('cache').status).toBe('review');
  expect(s.agent('cache').stopped).toBeFalsy();
  expect(paused(s.agent('cache').note)).toBeFalsy();
});

test.each(restarts)(
  'one that handed in and is written to during a limit can be started%s',
  async (_, then) => {
    const first = await serve();
    await first.handedIn('cache');
    await first.limited();
    await first.say('cache', 'and the tests?');
    await until(() => paused(first.agent('cache').note) === true, 'held');
    const s = await then(first);
    expect(await s.offered('cache')).toContain('Resume cache now?');
    expect((await s.resume('cache')).agents[0]).toMatchObject({ started: true });
    await until(() => sentTo(s, 'cache').includes('and the tests?'), 'read');
    expect(s.agent('cache').status).toBe('review');
    expect(sentTo(s, 'cache').filter((text) => text.startsWith('You were'))).toEqual([]);
    await expect.poll(() => s.offered('cache')).toBeUndefined();
  },
);

test('it can also be started without room', async () => {
  const s = await serve();
  await s.handedIn('cache');
  await s.limited();
  await s.say('cache', 'and the tests?');
  await until(() => paused(s.agent('cache').note) === true, 'held');
  expect((await s.resume('cache', true)).agents[0]).toMatchObject({ started: true });
  await until(() => sentTo(s, 'cache').includes('and the tests?'), 'read');
});

test.each(restarts)('a follow-up it was refused on can be gone on with%s', async (_, then) => {
  const first = await serve();
  await first.handedIn('cache');
  await first.say('cache', 'open');
  await until(() => first.runners('cache').length === 2, 'written to');
  const cut = first.runners('cache')[1]!;
  await until(() => cut.sent.length > 0, 'read');
  cut.outOfTokens();
  await until(() => paused(first.agent('cache').note) === true, 'held');
  await until(() => cut.closed, 'the process gone');
  const s = await then(first);
  const before = s.runners('cache').length;
  expect((await s.resume('cache')).agents[0]).toMatchObject({ started: true });
  await until(() => s.runners('cache').length === before + 1, 'resumed');
  await until(() => s.runners('cache').at(-1)!.sent.length > 0, 'told');
  expect(s.runners('cache').at(-1)!.sent[0]!.text).toContain('the account was out of tokens');
});

test.each(restarts)('a thread held by a limit is answered%s', async (_, then) => {
  const first = await serve();
  const questions = [{ text: 'Which client?', recommendation: 'ioredis' }];
  await first.handedIn('cache', { questions }, 'plan');
  await first.limited();
  const { thread } = await first.client.request('discussion.open', {
    session: first.ids[0]!,
    agent: 'cache',
    item: 'question',
    n: 1,
  });
  await first.client.request('chat.send', {
    session: first.ids[0]!,
    target: { to: 'thread', id: thread.id },
    text: 'why ioredis?',
    messageId: randomUUID(),
  });
  await until(() => paused(first.agent('cache').note) === true, 'held');
  const s = await then(first);
  expect(await s.offered('cache')).toContain('Resume cache now?');
  expect((await s.resume('cache')).agents[0]).toMatchObject({ started: true });
  await until(() => sentTo(s, 'cache').some((text) => text.includes('why ioredis?')), 'asked');
  expect(s.agent('cache').status).toBe('discussing');
});

test.each(restarts)('a thread cut by a limit is answered%s', async (_, then) => {
  const first = await serve();
  const questions = [{ text: 'Which client?', recommendation: 'ioredis' }];
  await first.handedIn('cache', { questions }, 'plan');
  const { thread } = await first.client.request('discussion.open', {
    session: first.ids[0]!,
    agent: 'cache',
    item: 'question',
    n: 1,
  });
  await first.client.request('chat.send', {
    session: first.ids[0]!,
    target: { to: 'thread', id: thread.id },
    text: 'open',
    messageId: randomUUID(),
  });
  await until(() => (first.runners('cache')[1]?.sent.length ?? 0) > 0, 'answering');
  first.runners('cache')[1]!.outOfTokens();
  await until(() => paused(first.agent('cache').note) === true, 'held');
  await until(() => first.runners('cache')[1]!.closed, 'the process gone');
  const s = await then(first);
  const before = s.runners('cache').length;
  expect((await s.resume('cache')).agents[0]).toMatchObject({ started: true });
  await until(() => (s.runners('cache')[before]?.sent.length ?? 0) > 0, 'resumed');
  expect(s.runners('cache')[before]!.sent[0]!.text).toContain('open');
  expect(s.agent('cache').status).toBe('discussing');
});

test('refused, an agent is paused whatever model it is recorded with', async () => {
  const s = await serve();
  const cache = await s.launch('cache', s.ids[0], 'default');
  cache.outOfTokens({ models: ['opus'] });
  await until(() => paused(s.agent('cache').note) === true, 'paused');
  await until(() => cache.closed, 'the process gone');
  expect((await s.resume('cache')).agents[0]).toMatchObject({ started: true });
});

test.each(restarts)('one waiting for room is held too, and started by hand%s', async (_, then) => {
  const first = await serve(clock(), home(1));
  const one = await first.launch('one');
  await first.create('five');
  await until(() => !!first.agent('five').waitingForRoomSince, 'waiting');
  one.outOfTokens();
  await until(() => paused(first.agent('five').note) === true, 'held');
  const s = await then(first);
  expect(paused(s.agent('five').note)).toBe(true);
  expect((await s.resume('five', true)).agents[0]).toMatchObject({ started: true });
});

test('a good turn lifts the block, the question stays while an agent is held', async () => {
  const s = await serve();
  const [cart] = s.ids as [string];
  const cache = await s.launch('cache');
  cache.outOfTokens();
  await until(() => paused(s.agent('cache').note) === true, 'paused');
  await s.client.request('chat.send', {
    session: cart,
    target: { to: 'main' },
    text: 'hello',
    messageId: randomUUID(),
  });
  await expect.poll(async () => (await s.asked())[0]?.text).toContain('The tokens are back.');
  await s.create('after');
  await until(() => (s.runners('after')[0]?.sent.length ?? 0) > 0, 'after briefed');
  expect(await s.asked()).toHaveLength(1);
  await s.resume('cache');
  await expect.poll(async () => (await s.asked()).length).toBe(0);
});

test('a fork deferred to the end of the main turn does not start after a restart', async () => {
  const first = await serve();
  const [cart] = first.ids as [string];
  const say = (text: string) =>
    first.client.request('chat.send', {
      session: cart,
      target: { to: 'main' },
      text,
      messageId: randomUUID(),
    });
  await first.client.request('session.resume', { session: cart });
  await say('hello');
  await say('open');
  await first.client.request('agent.create', {
    session: cart,
    name: 'twin',
    task: 'Look',
    kind: 'research',
    mode: 'fork',
    mission: 'Look.',
  });
  expect(first.agent('twin').deferred).toBe(true);
  const other = await first.launch('other', first.ids[1]);
  other.outOfTokens();
  await until(() => paused(first.agent('other', first.ids[1]).note) === true, 'other paused');
  const { id } = first.agent('twin');
  await first.stop();
  // As a server that died leaves it: a stop marks it down instead.
  inCarnet(first.env, (carnet) => {
    carnet.agents.clearStop(id);
    carnet.agents.setDeferred(id, true);
  });
  const s = await restart(first);
  await until(() => paused(s.agent('twin').note) === true, 'held');
  expect(s.runners('twin')).toEqual([]);
});

const HOUR = 3_600_000;

const wait = async (s: Served) => {
  await expect.poll(async () => (await s.asked()).length).toBe(1);
  const [question] = await s.asked();
  await s.client.request('pending.reply', {
    session: s.ids[0]!,
    item: question!.id,
    option: 'limit:wait',
  });
  expect(await s.asked()).toEqual([]);
};

const started = (s: Served) => s.harness.runners.filter((one) => one.opts.agent);

test('a far or unknown limit recommends what it can offer', async () => {
  const s = await serve();
  const cache = await s.launch('cache');
  cache.outOfTokens({ until: s.time.in(30) });
  await expect.poll(async () => (await s.asked()).length).toBe(1);
  const [far] = await s.asked();
  expect(far!.options.map((one) => [one.id, one.recommended, !!one.unavailable])).toEqual([
    ['limit:wait', true, false],
    ['limit:nothing', false, false],
    ['limit:substitute', false, true],
  ]);
});

test.each(restarts)(
  'waited for, one is tried at the time and the others follow%s',
  async (_, then) => {
    const first = await serve();
    const one = await first.launch('one');
    const two = await first.launch('two');
    const back = first.time.in(1);
    one.outOfTokens({ until: back });
    two.outOfTokens({ until: back });
    await until(() => paused(first.agent('two').note) === true, 'two paused');
    await wait(first);
    const s = await then(first);
    const before = started(s).length;
    await settle();
    expect(started(s)).toHaveLength(before);

    // The one tried stays in its turn: the other one waits for its end.
    s.harness.holdAgents = true;
    s.time.later(2 * HOUR);
    await until(() => started(s).length === before + 1, 'one tried');
    await until(() => started(s).at(-1)!.sent.length > 0, 'told');
    await settle();
    expect(started(s)).toHaveLength(before + 1);
  },
);

test.each([
  ['before', 0],
  ['after', 2 * HOUR],
])('everything goes on once a try works, restarted %s the time', async (_, ahead) => {
  const first = await serve();
  await first.handedIn('asked');
  const one = await first.launch('one');
  one.outOfTokens({ until: first.time.in(1) });
  await until(() => paused(first.agent('one').note) === true, 'one paused');
  await first.say('asked', 'and the tests?');
  await until(() => paused(first.agent('asked').note) === true, 'asked held');
  await first.create('later');
  await until(() => paused(first.agent('later').note) === true, 'later held');
  await wait(first);
  await first.stop();
  first.time.later(ahead);
  const s = await restart(first);
  s.time.later(2 * HOUR - ahead);

  await until(() => sentTo(s, 'one').length > 0, 'one resumed');
  await until(() => sentTo(s, 'asked').includes('and the tests?'), 'asked read');
  await until(() => sentTo(s, 'later').length > 0, 'later briefed');
  await settle();
  expect(sentTo(s, 'asked').filter((text) => text === 'and the tests?')).toHaveLength(1);
  expect(await s.asked()).toEqual([]);
  expect(inCarnet(s.env, (carnet) => carnet.tokenLimits.list())).toEqual([]);
});

test('still out at the time, with a new time: all stay paused until it', async () => {
  const s = await serve();
  const one = await s.launch('one');
  const two = await s.launch('two');
  one.outOfTokens({ until: s.time.in(1) });
  two.outOfTokens({ until: s.time.in(1) });
  await until(() => paused(s.agent('two').note) === true, 'two paused');
  await wait(s);
  const before = started(s).length;
  s.harness.holdAgents = true;
  s.time.later(2 * HOUR);
  await until(() => started(s).length === before + 1, 'tried');
  const tried = started(s).at(-1)!;
  await until(() => tried.sent.length > 0, 'told');
  const back = s.time.in(3);
  tried.outOfTokens({ until: back });
  await until(() => tried.closed, 'paused again');
  await settle();
  expect(started(s)).toHaveLength(before + 1);
  expect(await s.asked()).toEqual([]);
  expect(s.told).toHaveLength(1);
  const [limit] = inCarnet(s.env, (carnet) => carnet.tokenLimits.list());
  expect(limit).toMatchObject({ choice: 'wait', until: back });
  expect(paused(s.agent('one').note)).toBe(true);
  expect(paused(s.agent('two').note)).toBe(true);

  s.time.later(4 * HOUR);
  await until(() => started(s).length === before + 2, 'tried again');
});

test('still out at the time, with none: asked again', async () => {
  const s = await serve();
  const one = await s.launch('one');
  one.outOfTokens({ until: s.time.in(1) });
  await until(() => paused(s.agent('one').note) === true, 'paused');
  await wait(s);
  s.harness.holdAgents = true;
  s.time.later(2 * HOUR);
  await until(() => started(s).length === 2, 'tried');
  const tried = started(s)[1]!;
  await until(() => tried.sent.length > 0, 'told');
  tried.outOfTokens();
  await expect.poll(async () => (await s.asked()).length).toBe(1);
  const [question] = await s.asked();
  expect(question!.options.filter((one) => !one.unavailable).map((one) => one.id)).toEqual([
    'limit:nothing',
  ]);
  expect(s.told).toHaveLength(2);
  await until(() => paused(s.agent('one').note) === true, 'paused again');
  await settle();
  expect(started(s)).toHaveLength(2);
});

test.each(restarts)('the session goes on by itself before its agents%s', async (_, then) => {
  const first = await serve();
  const [cart] = first.ids as [string];
  const say = (text: string) =>
    first.client.request('chat.send', { session: cart, target: { to: 'main' }, text });
  const cache = await first.launch('cache');
  await first.client.request('session.resume', { session: cart });
  await say('open');
  const main = first.harness.runners.findLast((one) => !one.opts.agent)!;
  await say('then this');
  const back = first.time.in(1);
  main.outOfTokens({ until: back });
  cache.outOfTokens({ until: back });
  await until(() => paused(first.agent('cache').note) === true, 'paused');
  await wait(first);
  const s = await then(first);
  const mains = () => s.harness.runners.filter((one) => !one.opts.agent);
  const read = () => mains().flatMap((one) => one.sent.map((input) => input.text));
  const agents = started(s).length;

  s.time.later(2 * HOUR);
  await until(() => read().some((text) => text.includes('The tokens are back')), 'went on');
  await until(() => read().some((text) => text.includes('then this')), 'queue sent');
  await until(() => started(s).length === agents + 1, 'agent resumed');
  expect(read().filter((text) => text.includes('then this'))).toHaveLength(1);
  expect(inCarnet(s.env, (carnet) => carnet.queue.list(cart))).toEqual([]);
});

test('waited for, a thread and a fork deferred to the main turn go on', async () => {
  const s = await serve();
  const [cart] = s.ids as [string];
  const questions = [{ text: 'Which client?', recommendation: 'ioredis' }];
  await s.handedIn('cache', { questions }, 'plan');
  const say = (text: string) =>
    s.client.request('chat.send', {
      session: cart,
      target: { to: 'main' },
      text,
      messageId: randomUUID(),
    });
  await s.client.request('session.resume', { session: cart });
  await say('hello');
  await say('open');
  await s.client.request('agent.create', {
    session: cart,
    name: 'twin',
    task: 'Look',
    kind: 'research',
    mode: 'fork',
    mission: 'Look.',
  });
  const other = await s.launch('other', s.ids[1]);
  other.outOfTokens({ until: s.time.in(1) });
  await until(() => paused(s.agent('other', s.ids[1]).note) === true, 'other paused');
  const { thread } = await s.client.request('discussion.open', {
    session: cart,
    agent: 'cache',
    item: 'question',
    n: 1,
  });
  await s.client.request('chat.send', {
    session: cart,
    target: { to: 'thread', id: thread.id },
    text: 'why ioredis?',
    messageId: randomUUID(),
  });
  await until(() => paused(s.agent('cache').note) === true, 'thread held');
  await expect.poll(async () => (await s.asked(s.ids[1])).length).toBe(1);
  const [question] = await s.asked(s.ids[1]);
  await s.client.request('pending.reply', {
    session: s.ids[1]!,
    item: question!.id,
    option: 'limit:wait',
  });
  const main = s.harness.runners.find(
    (one) => !one.opts.agent && one.opts.env?.['RUCHER_SESSION_ID'] === cart,
  )!;
  main.report({ type: 'turn-end', reason: 'interrupted' });

  s.time.later(2 * HOUR);
  await until(() => sentTo(s, 'cache').some((text) => text.includes('why ioredis?')), 'asked');
  await until(() => sentTo(s, 'twin').length > 0, 'twin briefed');
  await until(() => s.runners('other', s.ids[1]).length === 2, 'other resumed');
});

test.each([
  ['before', 0],
  ['after', 2 * HOUR],
])('a pause the server stops in the middle of stays held, back %s the time', async (_, ahead) => {
  const first = await serve();
  const cache = await first.launch('cache');
  cache.holding = true;
  await first.say('cache', 'and the tests?');
  await until(() => cache.unread.length === 1, 'unread');
  // The pause is still taking the message back.
  cache.withdraw = () => new Promise(() => undefined);
  cache.outOfTokens({ until: first.time.in(1) });
  await until(() => first.told.length === 1, 'told');
  await first.stop();
  first.time.later(ahead);
  const s = await restart(first);
  await settle();
  expect(s.agent('cache').stopped?.kind).toBe('paused');
  expect(s.harness.runners.filter((one) => one.opts.agent)).toEqual([]);
  await wait(s);
  s.time.later(2 * HOUR);
  await until(() => sentTo(s, 'cache').includes('and the tests?'), 'read');
  await settle();
  expect(sentTo(s, 'cache').filter((text) => text === 'and the tests?')).toHaveLength(1);
});

const main = (s: Served, session = s.ids[0]!) =>
  s.harness.runners.findLast(
    (one) => !one.opts.agent && one.opts.env?.['RUCHER_SESSION_ID'] === session,
  )!;

const toMain = (s: Served, text: string, session = s.ids[0]!) =>
  s.client.request('chat.send', {
    session,
    target: { to: 'main' },
    text,
    messageId: randomUUID(),
  });

const readByMains = (s: Served) =>
  s.harness.runners.filter((one) => !one.opts.agent).flatMap((one) => one.sent);

// A session cut in a turn, and an agent paused by the same limit.
async function cutSession(s: Served, until_ = s.time.in(1)) {
  const cache = await s.launch('cache');
  await s.client.request('session.resume', { session: s.ids[0]! });
  await toMain(s, 'open');
  const runner = main(s);
  await until(() => runner.sent.length > 0, 'main read');
  runner.outOfTokens({ until: until_ });
  cache.outOfTokens({ until: until_ });
  await until(() => paused(s.agent('cache').note) === true, 'paused');
  return runner;
}

// Its runner may be opened again for its agents: only a try would repeat.
async function expectNotTriedAgain(s: Served) {
  await settle();
  const count = s.harness.runners.length;
  await settle();
  expect(s.harness.runners).toHaveLength(count);
  expect(inCarnet(s.env, (carnet) => carnet.tokenLimits.holds())).toEqual([]);
}

test('a session that dies in its try is not tried again, the agent goes next', async () => {
  const s = await serve();
  const runner = await cutSession(s);
  await wait(s);
  runner.holding = true;
  s.time.later(2 * HOUR);
  await until(() => runner.unread.length === 1, 'told to go on');
  runner.die();
  await until(() => s.runners('cache').length === 2, 'agent tried');
  await expectNotTriedAgain(s);
});

test('a session that dies as it starts for its try is not tried again', async () => {
  const first = await serve();
  await cutSession(first);
  await wait(first);
  await first.stop();
  const s = await serve(first.time, { root: first.root, env: first.env }, first.sessions);
  s.harness.bootsSlowly = true;
  s.time.later(2 * HOUR);
  await until(() => s.harness.runners.some((one) => !one.opts.agent), 'started');
  main(s).die();
  await until(() => s.runners('cache').length === 1, 'agent tried');
  await expectNotTriedAgain(s);
});

test('the first sign of work proves the try: the others do not wait for its end', async () => {
  const s = await serve();
  const one = await s.launch('one');
  const two = await s.launch('two');
  one.outOfTokens({ until: s.time.in(1) });
  two.outOfTokens({ until: s.time.in(1) });
  await until(() => paused(s.agent('two').note) === true, 'two paused');
  await wait(s);
  s.harness.holdAgents = true;
  s.time.later(2 * HOUR);
  await until(() => started(s).length === 3, 'tried');
  const tried = started(s)[2]!;
  await until(() => tried.sent.length > 0, 'told');
  await settle();
  expect(started(s)).toHaveLength(3);
  await tried.read('mid-turn');
  tried.report({
    type: 'permission',
    id: randomUUID(),
    tool: 'Bash',
    line: 'runs `ls`',
    category: 'run',
    raw: {},
    toolCallId: 'call',
  });
  await until(() => started(s).length === 4, 'the other one');
});

test('a try that shows nothing gives its turn to the next after a while', async () => {
  const s = await serve();
  const one = await s.launch('one');
  const two = await s.launch('two');
  one.outOfTokens({ until: s.time.in(1) });
  two.outOfTokens({ until: s.time.in(1) });
  await until(() => paused(s.agent('two').note) === true, 'two paused');
  await wait(s);
  s.harness.holdAgents = true;
  s.time.later(2 * HOUR);
  await until(() => started(s).length === 3, 'tried');
  s.time.later(6 * 60_000);
  await until(() => started(s).length === 4, 'the next one');
});

test.each([
  ['one good turn', true],
  ['a lift with nothing to try', false],
])('after %s, the next refusal is another limit and asks again', async (_, goodTurn) => {
  const s = await serve();
  const cache = await s.launch('cache');
  cache.outOfTokens({ until: s.time.in(1) });
  await until(() => paused(s.agent('cache').note) === true, 'paused');
  await wait(s);
  if (!goodTurn) {
    await s.client.request('agent.close', { session: s.ids[0]!, agent: 'cache' });
  }
  s.time.later(2 * HOUR);
  await expect.poll(() => inCarnet(s.env, (carnet) => carnet.tokenLimits.list())).toEqual([]);
  const next = await s.launch('next');
  next.outOfTokens({ until: s.time.in(100) });
  await expect.poll(async () => (await s.asked()).length).toBe(1);
  expect(s.told).toHaveLength(2);
  await settle();
  const [limit] = inCarnet(s.env, (carnet) => carnet.tokenLimits.list());
  expect(limit!.choice).toBeNull();
});

const answer = async (s: Served, title: string, option: string) => {
  await expect.poll(async () => (await s.asked()).map((item) => item.title)).toContain(title);
  const item = (await s.asked()).find((one) => one.title === title)!;
  await s.client.request('pending.reply', { session: s.ids[0]!, item: item.id, option });
};

const OPUS = 'Claude Code is out of tokens for opus';
const ACCOUNT = 'Claude Code is out of tokens';

test.each([
  ['the model first', true],
  ['the account first', false],
])('Do nothing on one limit is kept when another is waited for, %s', async (_, opusFirst) => {
  const s = await serve();
  const [left, other] = opusFirst ? ['big', 'small'] : ['small', 'big'];
  const models = { big: 'opus', small: 'sonnet' } as const;
  const first = await s.launch(left!, s.ids[0], models[left as 'big']);
  first.outOfTokens({ until: s.time.in(1), ...(opusFirst ? { models: ['opus'] } : {}) });
  await until(() => paused(s.agent(left!).note) === true, 'first paused');
  await answer(s, opusFirst ? OPUS : ACCOUNT, 'limit:nothing');
  s.time.later(2 * HOUR);
  const second = await s.launch(other!, s.ids[0], models[other as 'big']);
  second.outOfTokens({ until: s.time.in(1), ...(opusFirst ? {} : { models: ['opus'] }) });
  await until(() => paused(s.agent(other!).note) === true, 'second paused');
  await answer(s, opusFirst ? ACCOUNT : OPUS, 'limit:wait');
  s.time.later(2 * HOUR);
  await until(() => s.runners(other!).length === 2, 'the waited one resumed');
  await settle();
  expect(s.runners(left!)).toHaveLength(1);
  expect(paused(s.agent(left!).note)).toBe(true);
});

test('the question stays when only a session was cut and another one works', async () => {
  const s = await serve();
  const [cart, billing] = s.ids as [string, string];
  await s.client.request('session.resume', { session: cart });
  await toMain(s, 'open');
  const runner = main(s);
  await until(() => runner.sent.length > 0, 'main read');
  runner.outOfTokens();
  await expect.poll(async () => (await s.asked()).length).toBe(1);
  await s.client.request('session.resume', { session: billing });
  await toMain(s, 'hello', billing);
  await expect.poll(async () => (await s.asked(cart))[0]?.text).toContain('The tokens are back.');
  await settle();
  const [question] = await s.asked(cart);
  expect(question!.options[0]!.id).toBe('limit:wait');
  await s.client.request('pending.reply', {
    session: cart,
    item: question!.id,
    option: 'limit:wait',
  });
  await until(
    () => readByMains(s).some((input) => input.text.includes('The tokens are back')),
    'went on',
  );
});

test('cut sessions go on a few at a time', async () => {
  const first = await serve(clock(), home(), ['one', 'two', 'three', 'four']);
  const until_ = first.time.in(1);
  for (const session of first.ids) {
    await first.client.request('session.resume', { session });
    await toMain(first, 'open', session);
    const runner = main(first, session);
    await until(() => runner.sent.length > 0, 'read');
    runner.outOfTokens({ until: until_ });
  }
  await expect
    .poll(() => inCarnet(first.env, (carnet) => carnet.tokenLimits.holds().length))
    .toBe(4);
  await wait(first);
  await first.stop();
  const s = await serve(first.time, { root: first.root, env: first.env }, first.sessions);
  s.harness.bootsSlowly = true;
  s.time.later(2 * HOUR);
  const mains = () => s.harness.runners.filter((one) => !one.opts.agent);
  await until(() => mains().length === 1, 'one tried');
  await settle();
  expect(mains()).toHaveLength(1);
  await mains()[0]!.boot();
  await until(() => mains().length === 3, 'two more');
  await settle();
  expect(mains()).toHaveLength(3);
  await mains()[1]!.boot();
  await mains()[2]!.boot();
  await until(() => mains().length === 4, 'the last one');
});

// A session cut in a turn.
async function cutInTurn(s: Served, session: string) {
  await s.client.request('session.resume', { session });
  await toMain(s, 'open', session);
  const runner = main(s, session);
  await until(() => runner.sent.length > 0, 'main read');
  runner.outOfTokens({ until: s.time.in(1) });
  await expect
    .poll(() => inCarnet(s.env, (carnet) => carnet.tokenLimits.holds().length))
    .toBeGreaterThan(0);
}

const holds = (s: Served) => inCarnet(s.env, (carnet) => carnet.tokenLimits.holds());

test.each<[string, (carnet: Carnet, session: string) => unknown]>([
  ['deleted', (carnet, session) => carnet.sessions.discard(session)],
  [
    'merged into another',
    (carnet, session) => carnet.sessions.merge(session, carnet.sessions.byName('cart')!.id),
  ],
  ['archived', (carnet, session) => carnet.sessions.drop(session, { byHand: true })],
])('a session %s while waited for stops neither the server nor the others', async (_, remove) => {
  const first = await serve();
  const [cart, billing] = first.ids as [string, string];
  const cache = await first.launch('cache');
  await cutInTurn(first, billing);
  cache.outOfTokens({ until: first.time.in(1) });
  await until(() => paused(first.agent('cache').note) === true, 'paused');
  await wait(first);
  await first.stop();
  // The next server has not opened it: no close of its own lets the hold go.
  const s = await serve(first.time, { root: first.root, env: first.env }, ['cart']);
  inCarnet(s.env, (carnet) => remove(carnet, billing));
  s.time.later(2 * HOUR);
  await until(() => s.runners('cache', cart).length === 1, 'the agent resumed');
  await expect.poll(() => holds(s)).toEqual([]);
  await s.client.request('state.snapshot', {});
});

test('a session the user closes after Wait and resume is not opened again', async () => {
  const s = await serve();
  await cutInTurn(s, s.ids[0]!);
  await wait(s);
  await s.client.request('session.close', { session: s.ids[0]! });
  s.time.later(2 * HOUR);
  await expectNotTriedAgain(s);
  await expect.poll(() => inCarnet(s.env, (carnet) => carnet.tokenLimits.list())).toEqual([]);
});

// A workspace whose repo takes worktrees, with these equivalents set.
function equipped(equivalents: Record<string, string> = {}) {
  const made = home();
  const repo = join(made.root, 'repos', 'shop-api');
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'cart.ts'), 'export const cart = [];\n');
  git('add', '.');
  git('commit', '-qm', 'cart');
  const config = globalConfigPath(rucherPaths(made.env).config);
  writeFileSync(config, JSON.stringify({ machine: { points: 8 }, tokens: { equivalents } }));
  return made;
}

function secondHarness(): FakeHarness {
  const harness = fakeHarness();
  listModels(harness);
  harness.id = 'grok-build';
  // It is driven with Claude Code's tool names.
  registerHarness({ ...harnessDialect(), id: harness.id });
  return harness;
}

async function choose(s: Served, option: string) {
  await expect.poll(async () => (await s.asked()).length).toBe(1);
  const [question] = await s.asked();
  await s.client.request('pending.reply', {
    session: s.ids[0]!,
    item: question!.id,
    option,
  });
}

const offeredSubstitute = async (s: Served) => {
  await expect.poll(async () => (await s.asked()).length).toBe(1);
  const [question] = await s.asked();
  return {
    text: question!.text,
    substitute: question!.options.find((one) => one.id === 'limit:substitute'),
    recommended: question!.options.find((one) => one.recommended)?.id,
  };
};

const briefed = (runners: FakeHarness['runners'], id: number) =>
  runners.filter((one) => one.opts.agent?.id === id).at(-1);

test('substitute: the old agent closes first, its work and messages go on', async () => {
  const s = await serve(clock(), equipped({ 'claude-code/opus': 'claude-code/sonnet' }));
  await s.create('cache', s.ids[0]!, 'opus', 'implement');
  await until(() => (s.runners('cache')[0]?.sent.length ?? 0) > 0, 'cache briefed');
  await s.say('cache', 'open');
  const old = s.runners('cache')[0]!;
  const { id, isolatedSpace } = s.agent('cache');
  writeFileSync(join(isolatedSpace!, 'cart.ts'), 'export const cart = [1];\n');
  writeFileSync(join(isolatedSpace!, 'total.ts'), 'export const total = 0;\n');
  const transcript = join(
    s.env.CLAUDE_CONFIG_DIR!,
    'projects',
    isolatedSpace!.replace(/[^a-zA-Z0-9]/g, '-'),
    `${s.agent('cache').harnessRef}.jsonl`,
  );
  mkdirSync(dirname(transcript), { recursive: true });
  writeFileSync(transcript, '');
  inCarnet(s.env, (carnet) =>
    carnet.questions.add(s.ids[0]!, 'cache', [{ text: 'Which store?', recommendation: 'redis' }]),
  );
  old.outOfTokens({ until: s.time.in(30), models: ['opus'] });
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');

  const question = await offeredSubstitute(s);
  expect(question.substitute).toMatchObject({ label: 'Substitute with sonnet' });
  expect(question.recommended).toBe('limit:substitute');
  await s.say('cache', 'also sum it');

  // Whether every earlier runner of the agent was closed as the next one started.
  const inOrder: boolean[] = [];
  const start = s.harness.start.bind(s.harness);
  s.harness.start = (opts) => {
    if (opts.agent?.id === id) inOrder.push(s.runners('cache-2').every((one) => one.closed));
    return start(opts);
  };
  await choose(s, 'limit:substitute');

  await until(
    () =>
      briefed(s.harness.runners, id)!.sent.some((input: RunnerInput) =>
        input.text.includes('also sum it'),
      ),
    'the message read',
  );
  expect(inOrder).toEqual([true]);
  expect(old.closed).toBe(true);
  const next = briefed(s.harness.runners, id)!;
  expect(next.opts.model).toBe('sonnet');
  expect(next.opts.cwd).toBe(isolatedSpace);
  const brief = next.sent[0]!.text;
  expect(brief).toContain('Look.');
  expect(brief).toContain('You take over');
  expect(brief).toContain('+export const cart = [1];');
  expect(brief).toContain('total.ts');
  expect(brief).toContain(transcript);
  expect(readFileSync(join(isolatedSpace!, 'total.ts'), 'utf8')).toContain('total');
  expect(s.agent('cache-2')).toMatchObject({ id, model: 'sonnet', isolatedSpace });
  expect(s.agent('cache')).toMatchObject({ status: 'closed', isolatedSpace: null });
  expect(await s.asked()).toEqual([]);
  expect(brief).toContain('Which store?');
  expect(inCarnet(s.env, (carnet) => carnet.questions.list(s.ids[0]!, 'cache-2'))).toHaveLength(1);

  // It hits a limit too: asked about its own, with nothing set to take its place.
  await s.say('cache-2', 'open');
  next.outOfTokens({ until: s.time.in(30), models: ['sonnet'] });
  await until(() => paused(s.agent('cache-2').note) === true, 'cache-2 paused');
  const again = await offeredSubstitute(s);
  expect(again.substitute).toMatchObject({
    unavailable: true,
    label: 'Substitute: no equivalent of claude-code/sonnet is set in tokens.equivalents',
  });
  expect(again.recommended).toBe('limit:wait');
});

test.each<[string, Record<string, string>, string]>([
  ['no equivalent', {}, 'no equivalent of claude-code/opus is set in tokens.equivalents'],
  [
    'a harness the server cannot run',
    { 'claude-code/opus': 'grok-build/fast' },
    'this server cannot run grok-build',
  ],
  [
    'an equivalent the limit covers',
    { 'claude-code': 'claude-code/opus' },
    'opus is out of tokens too',
  ],
  [
    'an equivalent with no model, the default being limited',
    { 'claude-code/opus': 'claude-code' },
    'the default model of Claude Code is out of tokens too',
  ],
  [
    'an alias of the limited default',
    { 'claude-code/opus': 'claude-code/default' },
    'default is out of tokens too',
  ],
  [
    'an equivalent whose model cannot be told',
    { 'claude-code/opus': 'claude-code/opusplan' },
    'opusplan may be the limited model',
  ],
])('substitute is greyed out with %s', async (_, equivalents, reason) => {
  const s = await serve(clock(), equipped(equivalents));
  const cache = await s.launch('cache', s.ids[0]!, 'opus');
  cache.outOfTokens({ until: s.time.in(30), models: ['opus'] });
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');

  const question = await offeredSubstitute(s);
  expect(question.substitute).toMatchObject({
    unavailable: true,
    label: `Substitute: ${reason}`,
  });
  expect(question.recommended).toBe('limit:wait');
  await expect(choose(s, 'limit:substitute')).rejects.toThrow();
});

test('a harness named alone is not passed an effort its default model lacks', async () => {
  const other = secondHarness();
  other.models = () => Promise.resolve([{ id: 'small', default: true }]);
  other.capabilities.effort = () => ['low'];
  const s = await serve(clock(), equipped({ 'claude-code': 'grok-build' }), ['cart'], [other]);
  await s.client.request('agent.create', {
    session: s.ids[0]!,
    name: 'cache',
    task: 'Look at cache',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
    effort: 'high',
  });
  await until(() => (s.runners('cache')[0]?.sent.length ?? 0) > 0, 'cache briefed');
  await s.say('cache', 'open');
  const { id } = s.agent('cache');
  s.runners('cache')[0]!.outOfTokens({ until: s.time.in(30) });
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');
  await choose(s, 'limit:substitute');

  await until(() => (briefed(other.runners, id)?.sent.length ?? 0) > 0, 'briefed on the other');
  expect(briefed(other.runners, id)!.opts.effort).toBeUndefined();
});

test('substitute on another harness, which a server without it leaves held', async () => {
  const made = equipped({
    'claude-code': 'grok-build/fast',
    'grok-build/fast': 'claude-code/haiku',
  });
  const other = secondHarness();
  const time = clock();
  const s = await serve(time, made, ['cart', 'billing'], [other]);
  const cache = await s.launch('cache');
  const { id } = s.agent('cache');
  // The whole account: nothing of the first harness can stand in.
  cache.outOfTokens({ until: s.time.in(30) });
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');
  await choose(s, 'limit:substitute');

  await until(() => (briefed(other.runners, id)?.sent.length ?? 0) > 0, 'briefed on the other');
  const next = briefed(other.runners, id)!;
  expect(next.opts.model).toBe('fast');
  expect(s.agent('cache-2')).toMatchObject({ harness: 'grok-build', harnessRef: next.id });

  await s.say('cache-2', 'open');
  next.outOfTokens({ until: s.time.in(30) });
  await until(() => paused(s.agent('cache-2').note) === true, 'cache-2 paused');
  const question = await offeredSubstitute(s);
  expect(question.substitute).toMatchObject({
    unavailable: true,
    label: 'Substitute: haiku is out of tokens too',
  });
  await choose(s, 'limit:wait');

  await s.stop();
  time.later(31 * 3_600_000);
  const after = await serve(time, made, ['cart', 'billing']);
  for (const session of after.ids) {
    await after.client.request('session.resume', { session });
  }
  await settle();
  expect(started(after)).toEqual([]);
  expect(paused(after.agent('cache-2').note)).toBe(true);
  expect(inCarnet(made.env, (carnet) => carnet.tokenLimits.holds())).toContainEqual(
    expect.objectContaining({ subject: `agent:${id}`, choice: 'wait' }),
  );
});

test('a substitution chosen before a restart is made after it', async () => {
  const made = equipped({ 'claude-code/opus': 'claude-code/sonnet' });
  const s = await serve(clock(), made);
  const cache = await s.launch('cache', s.ids[0]!, 'opus');
  const { id } = s.agent('cache');
  cache.outOfTokens({ until: s.time.in(30), models: ['opus'] });
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');
  await s.stop();
  inCarnet(made.env, (carnet) => {
    const [limit] = carnet.tokenLimits.list();
    carnet.tokenLimits.choose(limit!.id, 'substitute');
  });

  const after = await restart(s);

  await until(() => (briefed(after.harness.runners, id)?.sent.length ?? 0) > 0, 'briefed');
  expect(briefed(after.harness.runners, id)!.opts.model).toBe('sonnet');
  expect(after.agent('cache-2').id).toBe(id);
});

test('under substitute the session waits for its tokens, and is never replaced', async () => {
  const s = await serve(clock(), equipped({ 'claude-code/opus': 'claude-code/sonnet' }));
  const cache = await s.launch('cache', s.ids[0]!, 'opus');
  await s.client.request('session.resume', { session: s.ids[0]! });
  await toMain(s, 'open');
  const session = main(s);
  await until(() => session.sent.length > 0, 'main read');
  const back = s.time.in(1);
  session.outOfTokens({ until: back, models: ['opus'] });
  cache.outOfTokens({ until: back, models: ['opus'] });
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');

  await choose(s, 'limit:substitute');

  await until(() => s.harness.runners.some((one) => one.opts.model === 'sonnet'), 'replaced');
  await settle();
  const mains = () => s.harness.runners.filter((one) => !one.opts.agent);
  const told = () =>
    mains()
      .flatMap((one) => one.sent)
      .filter((input: RunnerInput) => input.text.includes('The tokens are back')).length;
  expect(told()).toBe(0);
  s.time.later(2 * HOUR);
  await until(() => told() === 1, 'the session goes on');
});

test('a substitute that cannot start keeps the worktree and brief, and can be resumed', async () => {
  const s = await serve(clock(), equipped({ 'claude-code/opus': 'claude-code/sonnet' }));
  await s.create('cache', s.ids[0]!, 'opus', 'implement');
  await until(() => (s.runners('cache')[0]?.sent.length ?? 0) > 0, 'cache briefed');
  await s.say('cache', 'open');
  const { id, isolatedSpace } = s.agent('cache');
  writeFileSync(join(isolatedSpace!, 'total.ts'), 'export const total = 0;\n');
  s.runners('cache')[0]!.outOfTokens({ until: s.time.in(30), models: ['opus'] });
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');
  s.harness.startError = new Error('no process');

  await choose(s, 'limit:substitute');
  await expect.poll(() => s.agent('cache-2').stopped?.kind).toBe('down');

  expect(readFileSync(join(isolatedSpace!, 'total.ts'), 'utf8')).toContain('total');
  s.harness.startError = undefined;
  await s.client.request('agent.resume', { session: s.ids[0]!, agents: ['cache-2'] });
  await until(() => (briefed(s.harness.runners, id)?.opts.model ?? '') === 'sonnet', 'started');
  await until(() => briefed(s.harness.runners, id)!.sent.length > 0, 'briefed');
  expect(briefed(s.harness.runners, id)!.sent[0]!.text).toContain('You take over');
});

const HANDED_IN = 'it was handed in, do not redo it';

// Hands in on opus, its process gone.
async function handedInOnOpus(s: Served) {
  await s.create('cache', s.ids[0]!, 'opus');
  await until(() => (s.runners('cache')[0]?.sent.length ?? 0) > 0, 'cache briefed');
  await s.say('cache', s.done('cache'));
  await until(() => s.runners('cache')[0]!.closed, 'cache handed in');
  return s.agent('cache').id;
}

async function hitOnOpus(s: Served) {
  const other = await s.launch('other', s.ids[0]!, 'opus');
  other.outOfTokens({ until: s.time.in(30), models: ['opus'] });
  await until(() => paused(s.agent('other').note) === true, 'other paused');
}

test('a substitute for one that handed in does only what was asked since', async () => {
  const s = await serve(clock(), equipped({ 'claude-code/opus': 'claude-code/sonnet' }));
  const id = await handedInOnOpus(s);
  await hitOnOpus(s);
  await s.say('cache', 'also cover eviction');
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');

  await choose(s, 'limit:substitute');

  await until(
    () =>
      briefed(s.harness.runners, id)!.sent.some((input: RunnerInput) =>
        input.text.includes('also cover eviction'),
      ),
    'the message read',
  );
  const next = briefed(s.harness.runners, id)!;
  expect(next.opts.model).toBe('sonnet');
  expect(next.sent[0]!.text).toContain(HANDED_IN);
  expect(next.sent[0]!.text).toContain('Its report, as handed in:');
});

test('one that handed in and is asked nothing since is not replaced', async () => {
  const made = equipped({ 'claude-code/opus': 'claude-code/sonnet' });
  const s = await serve(clock(), made);
  const id = await handedInOnOpus(s);
  await hitOnOpus(s);
  await s.say('cache', 'never mind');
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');
  await s.stop();
  // Held still, with nothing left for it to do.
  inCarnet(made.env, (carnet) => {
    for (const { id: agent, entry } of carnet.agents.roomEntries()) {
      const emptied = { ...entry, messages: [], shown: [] };
      if (agent === id) carnet.agents.keepRoomEntry(id, emptied);
    }
    for (const message of carnet.agents.keptMessages()) {
      if (message.agentId === id) carnet.agents.dropMessage(id, message.id);
    }
  });

  const after = await restart(s);

  const question = await offeredSubstitute(after);
  expect(question.text).toContain('Substitute replaces other with sonnet, in the same worktree.');
  expect(question.text).toContain(
    'Left to wait for the expected time, then go on by themselves: cache.',
  );
  await choose(after, 'limit:substitute');
  await until(() => after.harness.runners.some((one) => one.opts.model === 'sonnet'), 'replaced');
  await settle();
  expect(after.agent('cache')).toMatchObject({ id, model: 'opus', status: 'review' });
  expect(briefed(after.harness.runners, id)).toBeUndefined();
});

test('nothing the old agent left running outlives the start of its substitute', async () => {
  const monitor = createMachineMonitor();
  const made = equipped({ 'claude-code/opus': 'claude-code/sonnet' });
  const s = await serve(clock(), made, ['cart', 'billing'], [], monitor);
  const cache = await s.launch('cache', s.ids[0]!, 'opus');
  const { id } = s.agent('cache');
  cache.outOfTokens({ until: s.time.in(30), models: ['opus'] });
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');
  await until(() => cache.closed, 'cache stopped');
  await settle();
  // Left running after its pause.
  const mark = randomUUID();
  const left = spawn('sleep', ['60'], {
    env: { ...process.env, [PROCESS_MARK]: mark },
    stdio: 'ignore',
  });
  cleanups.push(() => void left.kill('SIGKILL'));
  monitor.track({ session: s.ids[0]!, agent: id }, mark, left.pid!);
  const heavy = randomUUID();
  const command = spawn('sleep', ['60'], {
    env: { ...process.env, [PROCESS_MARK]: mark, [COMMAND_MARK]: heavy },
    stdio: 'ignore',
  });
  cleanups.push(() => void command.kill('SIGKILL'));
  monitor.trackCommand({ session: s.ids[0]!, agent: id }, heavy, command.pid!);
  const ended: boolean[] = [];
  const start = s.harness.start.bind(s.harness);
  s.harness.start = (opts) => {
    if (opts.agent?.id === id) {
      ended.push(left.signalCode !== null && command.signalCode !== null);
    }
    return start(opts);
  };

  await choose(s, 'limit:substitute');

  await until(() => ended.length > 0, 'replaced');
  expect(ended).toEqual([true]);
});

test('a substitute refused by the limit it was made for is not started again', async () => {
  const made = equipped({ 'claude-code/sonnet': 'claude-code' });
  const s = await serve(clock(), made);
  const cache = await s.launch('cache', s.ids[0]!, 'sonnet');
  const { id } = s.agent('cache');
  const back = s.time.in(30);
  cache.outOfTokens({ until: back, models: ['sonnet'] });
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');
  await choose(s, 'limit:substitute');
  await until(() => (briefed(s.harness.runners, id)?.sent.length ?? 0) > 0, 'briefed');
  await until(() => briefed(s.harness.runners, id) !== cache, 'replaced');
  await s.say('cache-2', 'open');
  const refused = briefed(s.harness.runners, id)!;
  const runners = () => s.harness.runners.filter((one) => one.opts.agent?.id === id).length;

  refused.outOfTokens({ until: back, models: ['sonnet'] });

  await until(() => paused(s.agent('cache-2').note) === true, 'cache-2 paused');
  const count = runners();
  await settle();
  expect(runners()).toBe(count);
  expect(await s.asked()).toEqual([]);

  await s.client.request('agent.resume', { session: s.ids[0]!, agents: ['cache-2'] });
  await until(() => runners() === count + 1, 'resumed by hand');
  const resumed = briefed(s.harness.runners, id)!;
  await until(() => resumed.sent.length > 0, 'told');
  await s.say('cache-2', 'open');
  resumed.outOfTokens({ until: back, models: ['sonnet'] });
  await until(() => paused(s.agent('cache-2').note) === true, 'paused again');
  await settle();
  expect(runners()).toBe(count + 1);

  const after = await restart(s);
  await settle();
  expect(briefed(after.harness.runners, id)).toBeUndefined();
  expect(after.agent('cache-2')).toMatchObject({ id, model: null });
});

test.each(['job.stop', 'chat.interrupt', 'agent_interrupt'] as const)(
  'after %s no limit starts a paused agent again, a restart included',
  async (how) => {
    const first = await serve();
    const cache = await first.launch('cache', first.ids[0]!, 'opus');
    const { job } = first.agent('cache');
    const session = first.ids[0]!;
    if (how === 'agent_interrupt') await first.client.request('session.resume', { session });
    cache.outOfTokens({ until: first.time.in(2), models: ['opus'] });
    await until(() => paused(first.agent('cache').note) === true, 'cache paused');
    await wait(first);
    if (how === 'job.stop') await first.client.request('job.stop', { session, job: job! });
    else if (how === 'chat.interrupt') {
      await first.client.request('chat.interrupt', { session, target: { to: 'all' } });
    } else await toMain(first, `call agent_interrupt ${JSON.stringify({ job })}`, session);
    await until(() => first.agent('cache').stopped?.cause === 'on request', 'left paused');
    expect(holds(first)).toEqual([]);

    const s = await restart(first);
    s.time.later(3 * HOUR);
    await settle();
    expect(s.runners('cache')).toEqual([]);
    expect(s.agent('cache').note).toBe('paused: on request');
    s.resume('cache').catch(() => undefined);
    await until(() => sentTo(s, 'cache').length > 0, 'resumed by hand');
    expect(holds(s)).toEqual([]);
  },
);

test('a thread of a replaced agent goes on in its new conversation, and the session is told', async () => {
  const s = await serve(clock(), equipped({ 'claude-code/opus': 'claude-code/sonnet' }));
  const session = s.ids[0]!;
  const id = await handedInOnOpus(s);
  inCarnet(s.env, (carnet) =>
    carnet.questions.add(session, 'cache', [{ text: 'Which store?', recommendation: 'redis' }]),
  );
  const { thread } = await s.client.request('discussion.open', {
    session,
    agent: 'cache',
    item: 'question',
    n: 1,
  });
  await hitOnOpus(s);
  await s.client.request('chat.send', {
    session,
    target: { to: 'thread', id: thread.id },
    text: 'why redis?',
  });
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');
  // Where a real transcript would have put it.
  const db = new DatabaseSync(databasePath(s.env), { timeout: 5_000 });
  db.exec("UPDATE discussion_turns SET start_ref = 'old-entry'");
  db.close();

  await choose(s, 'limit:substitute');

  await until(
    () =>
      briefed(s.harness.runners, id)?.sent.some((one) => one.text.includes('why redis?')) === true,
    'the thread message read',
  );
  const turns = inCarnet(s.env, (carnet) => carnet.discussions.turns(thread.id));
  expect(turns).toMatchObject([{ startRef: '', endRef: null }]);
  const lines = inCarnet(s.env, (carnet) => carnet.mainContext.list(session));
  expect(lines.find((line) => line.kind === 'agent.replaced')?.data).toEqual({
    name: 'cache',
    by: 'cache-2',
    model: 'sonnet',
  });
});

test.each(['limit:wait', 'limit:nothing'])(
  'an end held back by a limit of another session wakes its own once it is over, after %s',
  async (choice) => {
    woken = true;
    const s = await serve();
    const [cart, billing] = s.ids as [string, string];
    await s.client.request('session.resume', { session: billing });
    const other = await s.launch('other', cart, 'opus');
    const done = await s.launch('done', billing, 'haiku');
    other.outOfTokens({ until: s.time.in(1), models: ['opus'] });
    await until(() => paused(s.agent('other').note) === true, 'other paused');
    inCarnet(s.env, (carnet) => carnet.sessions.recordRun(billing, { model: 'opus' }));
    await s.client.request('chat.send', {
      session: billing,
      target: { to: 'agent', name: 'done' },
      text: s.done('done'),
    });
    await until(() => done.closed, 'done handed in');
    await new Promise((resolve) => setTimeout(resolve, 3_500));
    expect(main(s, billing).sent).toEqual([]);

    await choose(s, choice);
    s.time.later(2 * HOUR);
    if (choice === 'limit:nothing') s.resume('other').catch(() => undefined);
    await until(
      () => main(s, billing).sent.some((one) => one.text.includes('done')),
      'billing woken',
    );
  },
  20_000,
);

// Its turn was over: what refused it is the turn its background command opened.
test('one refused while it waited for its own command is held, not left', async () => {
  const s = await serve();
  const [cart] = s.ids as [string];
  await s.create('cache');
  await until(() => (s.runners('cache')[0]?.sent.length ?? 0) > 0, 'cache briefed');
  await settle();
  s.runners('cache')[0]!.outOfTokens();
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');
  await s.client.request('agent.resume', { session: cart, agents: ['cache'] });
  await until(() => (s.runners('cache')[1]?.sent.length ?? 0) > 0, 'cache resumed');
  expect(s.runners('cache')[1]!.sent[0]!.text).toContain('the account was out of tokens');
});

test('a resume that fails once its limit lifts is told', async () => {
  const s = await serve();
  const cache = await s.launch('cache');
  cache.outOfTokens({ until: s.time.in(2) });
  await until(() => paused(s.agent('cache').note) === true, 'cache paused');
  await wait(s);
  s.harness.startError = new Error('no harness today');
  s.time.later(3 * HOUR);
  await until(
    () =>
      inCarnet(s.env, (carnet) => carnet.mainContext.list(s.ids[0]!)).some(
        (line) => line.kind === 'agent.failed',
      ),
    'the failure told',
  );
});
