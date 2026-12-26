import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test } from 'vite-plus/test';
import { createWorkspace, dropWorkspace } from '@rucher/core';
import { databasePath } from '@rucher/system';
import type { ActionLine, EventPayload } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { bootHost } from './bare-host.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function boot() {
  const host = await bootHost();
  cleanups.push(() => host.stop());
  const connect = async (name: string) => {
    const client = await connectOrSpawn({ socketPath: host.socketPath, clientInfo: { name } });
    cleanups.unshift(() => client.close());
    await client.request('state.subscribe', {});
    return client;
  };
  const client = await connect('gui');
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const id = session.id;
  const told: EventPayload<'actions.changed'>['lines'][] = [];
  const jobs: EventPayload<'job.changed'>['line'][] = [];
  client.on('actions.changed', (event) => told.push(event.lines));
  client.on('job.changed', (event) => jobs.push(event.line));
  const say = (...calls: [string, Record<string, unknown>][]) =>
    client.request('chat.send', {
      session: id,
      target: { to: 'main' },
      text: calls.map(([tool, args]) => `call ${tool} ${JSON.stringify(args)}`).join('\n'),
    });
  const create = (name: string): [string, Record<string, unknown>] => [
    'agent_create',
    { name, task: `Work on ${name}`, kind: 'research', cold: true, mission: `Work on ${name}` },
  ];
  const lines = (): ActionLine[] => told.at(-1) ?? [];
  const history = () => client.request('chat.history', { session: id });
  return { host, client, connect, id, say, create, lines, history, jobs };
}

test('the session starting several agents makes one line that stands for its calls', async () => {
  const { connect, id, say, create, lines, history, jobs } = await boot();
  await say(create('api'), create('web'));
  await expect.poll(() => lines()[0]?.agents.length).toBe(2);
  expect(lines()).toHaveLength(1);
  const [line] = lines();
  expect(line).toMatchObject({
    text: 'Session started',
    agents: [
      { name: 'api', known: true },
      { name: 'web', known: true },
    ],
  });
  expect(line!.calls).toHaveLength(2);
  expect(line).not.toHaveProperty('failed');

  const read = await history();
  expect(read.actions).toEqual(lines());
  expect(read.messages.find((entry) => entry.id === line!.id)).toMatchObject({ kind: 'job' });
  // The log of the agents does not tell the start a second time.
  await expect.poll(() => jobs.length).toBeGreaterThan(1);
  expect((await history()).jobs!.map((job) => job.quiet)).toEqual([true, true]);
  const second = await connect('other window');
  expect((await second.request('chat.history', { session: id })).actions).toEqual(lines());
});

test('a refused start has its line, with the reason', async () => {
  const { say, create, lines } = await boot();
  await say(create('api'));
  await expect.poll(() => lines().length).toBe(1);
  await say(create('api'));
  await expect.poll(() => lines().length).toBe(2);
  expect(lines()[1]).toMatchObject({
    text: 'Session could not start',
    failed: true,
    reason: expect.stringContaining('api'),
    agents: [{ name: 'api', known: true }],
  });
});

test('the gestures of the user have their lines, a refusal included', async () => {
  const { client, id, lines } = await boot();
  const launch = () =>
    client.request('agent.create', {
      session: id,
      name: 'api',
      task: 'Work on api',
      kind: 'research',
      mode: 'cold',
      mission: 'Work on api',
    });
  await launch();
  await expect.poll(() => lines()[0]?.text).toBe('You started');
  expect(lines()[0]!.calls).toEqual([]);
  await expect(launch()).rejects.toThrow();
  await expect.poll(() => lines()[1]?.text).toBe('You could not start');
});

test('a gesture reaches every window, and several resumes are one line', async () => {
  const { client, connect, id, lines } = await boot();
  const second = await connect('other window');
  const heard: ActionLine[][] = [];
  second.on('actions.changed', (event) => heard.push(event.lines));
  await expect(
    client.request('agent.resume', { session: id, agents: ['nobody'] }),
  ).rejects.toThrow();
  await client.request('agent.create', {
    session: id,
    name: 'api',
    task: 'Work on api',
    kind: 'research',
    mode: 'cold',
    mission: 'Work on api',
  });
  await client.request('agent.resume', { session: id, agents: ['api'] });
  await expect.poll(() => lines().at(-1)?.text).toBe('You could not resume');
  await expect.poll(() => heard.at(-1)).toEqual(lines());
});

test('a resume the session asks for and is refused has its line, and the server goes on', async () => {
  const { say, lines } = await boot();
  await say(['agent_resume', { names: ['nobody'] }]);
  await expect.poll(() => lines()[0]?.text).toBe('Session could not resume');
  expect(lines()[0]).toMatchObject({ failed: true, agents: [{ name: 'nobody', known: false }] });
});

// Keeps an agent in a turn, on a permission nobody answers.
async function hold(client: Awaited<ReturnType<typeof boot>>['client'], id: string, name: string) {
  await client.request('chat.send', {
    session: id,
    target: { to: 'agent', name },
    text: 'ask look',
  });
  await expect
    .poll(async () => {
      const { runners } = await client.request('state.snapshot', {});
      return runners.flatMap((one) => one.permissions).length;
    })
    .toBe(1);
}

const userLaunch = (id: string, name: string) => ({
  session: id,
  name,
  task: `Work on ${name}`,
  kind: 'research' as const,
  mode: 'cold' as const,
  mission: `Work on ${name}`,
});

test('a start that fails corrects its own line, whoever made it', async () => {
  const { host, client, id, say, create, lines } = await boot();
  await say(['agent_list', {}]);
  await expect.poll(() => host.harness.runners.length).toBe(1);
  host.harness.startError = new Error('harness exploded');
  await say(create('api'));
  await expect.poll(() => lines()[0]?.text).toBe('Session could not start');
  await client.request('agent.create', userLaunch(id, 'web'));
  await expect.poll(() => lines()[1]?.text).toBe('You could not start');
  expect(lines()).toHaveLength(2);
  expect(lines().map((line) => line.reason)).toEqual([
    expect.stringContaining('harness exploded'),
    expect.stringContaining('harness exploded'),
  ]);
});

test('a start that waited for the end of the turn and fails corrects its line', async () => {
  const { host, say, lines } = await boot();
  await say(['agent_list', {}]);
  await expect.poll(() => host.harness.runners.length).toBe(1);
  host.harness.startError = new Error('harness exploded');
  await say(['agent_create', { name: 'api', task: 'Work on api', kind: 'research' }]);
  await expect.poll(() => lines()[0]?.text).toBe('Session could not start');
  expect(lines()).toHaveLength(1);
  expect(lines()[0]!.reason).toContain('harness exploded');
});

test('starts asked in two turns make two lines', async () => {
  const { say, create, lines, history } = await boot();
  await say(create('api'));
  await expect.poll(() => lines().length).toBe(1);
  await expect.poll(async () => (await history()).messages.at(-1)?.role).not.toBe('user');
  await say(create('web'));
  await expect.poll(() => lines().length).toBe(2);
});

test('stopping all names only the agents it stopped', async () => {
  const { client, id, lines } = await boot();
  await client.request('agent.create', userLaunch(id, 'api'));
  await client.request('agent.create', userLaunch(id, 'web'));
  await hold(client, id, 'web');
  await client.request('chat.interrupt', { session: id, target: { to: 'all' } });
  await expect.poll(() => lines().at(-1)?.text).toBe('You stopped');
  expect(lines().at(-1)!.agents).toEqual([{ name: 'web', known: true }]);
});

test('a message that puts a stopped agent back to work is a resume', async () => {
  const { client, id, say, create, lines } = await boot();
  await say(create('api'));
  await expect.poll(() => lines().length).toBe(1);
  await hold(client, id, 'api');
  await say(['agent_interrupt', { name: 'api' }]);
  await expect.poll(() => lines().at(-1)?.text).toBe('Session stopped');
  await say(['agent_modify', { name: 'api', text: 'Go on' }]);
  await expect.poll(() => lines().at(-1)?.text).toBe('Session resumed');
  const count = lines().length;
  await say(
    ['agent_modify', { name: 'api', text: 'And this' }],
    ['agent_resume', { names: ['x'] }],
  );
  await expect.poll(() => lines().at(-1)?.text).toBe('Session could not resume');
  expect(lines()).toHaveLength(count + 1);
});

type Booted = Awaited<ReturnType<typeof boot>>;

// Launches an agent as the user, once its runner has its first message.
async function launched({ host, client }: Booted, session: string, name: string) {
  const { agent } = await client.request('agent.create', userLaunch(session, name));
  const find = () => host.harness.runners.findLast((one) => one.opts.agent?.id === agent.id);
  await expect.poll(() => find()?.sent.length ?? 0).toBeGreaterThan(0);
  return find()!;
}

test('a stop of all that fails for one agent still stops the others, each on its line', async () => {
  const booted = await boot();
  const { client, id, lines } = booted;
  const api = await launched(booted, id, 'api');
  await launched(booted, id, 'web');
  await launched(booted, id, 'idle');
  for (const [count, name] of [
    [1, 'api'],
    [2, 'web'],
  ] as const) {
    await client.request('chat.send', {
      session: id,
      target: { to: 'agent', name },
      text: 'ask look',
    });
    await expect
      .poll(async () => {
        const { runners } = await client.request('state.snapshot', {});
        return runners.flatMap((one) => one.permissions).length;
      })
      .toBe(count);
  }
  api.interrupt = () => Promise.reject(new Error('no answer'));
  await expect(
    client.request('chat.interrupt', { session: id, target: { to: 'all' } }),
  ).rejects.toThrow('no answer');
  await expect.poll(() => lines().at(-1)?.text).toBe('You stopped');
  expect(lines().slice(-2)).toMatchObject([
    { text: 'You could not stop', reason: 'no answer', agents: [{ name: 'api' }] },
    { text: 'You stopped', agents: [{ name: 'web' }] },
  ]);
});

test('a workspace dropped under an open agent does not refuse a start in another session', async () => {
  const booted = await boot();
  const { host, client, id, lines } = booted;
  const old = () =>
    createWorkspace('old', { repos: [join(host.root, 'repos', 'shop-api')], env: host.env });
  old();
  const { session } = await client.request('session.create', {
    workspace: 'old',
    name: 'gone',
    kind: 'active',
  });
  await launched(booted, session.id, 'left');
  dropWorkspace('old', { env: host.env });
  const db = new DatabaseSync(databasePath(host.env), { timeout: 5_000 });
  db.exec("UPDATE agents SET note = 'moved' WHERE name = 'left'");
  db.close();
  await launched(booted, id, 'next');
  await expect.poll(() => lines().at(-1)?.agents[0]?.name).toBe('next');
  expect(lines().filter((line) => line.failed)).toEqual([]);
  // For the server to close its session as it stops.
  old();
});

test('detaching a session turns no start line into a failure', async () => {
  const booted = await boot();
  const { host, client, id, history } = booted;
  host.harness.slowBoot = true;
  await launched(booted, id, 'api');
  await client.request('session.detach', { session: id, confirmed: true });
  expect((await history()).actions).toMatchObject([{ text: 'You started' }]);
  expect((await history()).actions).toHaveLength(1);
});
