import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
} from '@rucher/core';
import { connectOrSpawn } from '@rucher/protocol/node';
import { rucherPaths } from '@rucher/system';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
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

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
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

async function serve(time = clock(), { root, env } = home(), sessions = ['cart', 'billing']) {
  const harness = fakeHarness();
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => harness,
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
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
  client.on('attention', ({ title }) => told.push(title));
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
    ['limit:nothing', false],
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
