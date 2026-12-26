import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test } from 'vite-plus/test';
import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { connectOrSpawn } from '@rucher/protocol/node';
import { databasePath } from '@rucher/system';
import { bootHost } from './bare-host.ts';
import type { FakeRunner } from './fake-harness.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const soon = { timeout: 8_000 };
const QUESTION = { text: 'Which store?', recommendation: 'redis' };

async function boot(config: object = {}) {
  const host = await bootHost(config, { wakeDelayMs: 150 });
  cleanups.push(() => host.stop());
  let client!: Awaited<ReturnType<typeof connectOrSpawn>>;
  const connect = async () => {
    client = await connectOrSpawn({
      socketPath: host.socketPath,
      clientInfo: { name: 'test' },
    });
  };
  await connect();
  cleanups.unshift(() => client.close());
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const id = session.id;
  const main = () => host.harness.runners.findLast((runner) => !runner.opts.agent)!;
  const db = <T>(run: (db: DatabaseSync) => T): T => {
    const open = new DatabaseSync(databasePath(host.env), { timeout: 5_000 });
    try {
      return run(open);
    } finally {
      open.close();
    }
  };
  // Calls a tool as the model of that runner would, within whatever turn is under way.
  const call = async (runner: FakeRunner, name: string, args: Record<string, unknown>) => {
    const { url, token } = runner.opts.mcp;
    const mcp = new McpClient({ name: 'fake-agent', version: '0.0.0' });
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    const result = await mcp.callTool({ name, arguments: args });
    await mcp.close();
    return JSON.stringify(result.content);
  };
  const agent = async (name: string, kind = 'research') => {
    const { agent: created } = await client.request('agent.create', {
      session: id,
      name,
      task: 't',
      kind,
      mode: 'cold',
      mission: 'Look.',
    });
    const find = () => host.harness.runners.findLast((item) => item.opts.agent?.id === created.id);
    await expect.poll(() => find()?.sent.length ?? 0, soon).toBeGreaterThan(0);
    return find()!;
  };
  // A tool call in a turn of the agent's own, which ends with it.
  const asAgent = (name: string, tool: string, args: object) =>
    client.request('chat.send', {
      session: id,
      target: { to: 'agent', name },
      text: `call ${tool} ${JSON.stringify(args)}`,
    });
  const handIn = async (name: string, extra: object = {}) => {
    const path = host.write(name, 'Done.\n');
    await asAgent(name, 'agent_done', { name, report_path: path, ...extra });
  };
  const say = (text: string, mode?: 'steer') =>
    client.request('chat.send', {
      session: id,
      target: { to: 'main' },
      text,
      ...(mode ? { mode } : {}),
    });
  const pending = async () => (await client.request('pending.list', { session: id })).items;
  const gesture = async () => (await pending()).find((item) => item.id.startsWith('gesture:'));
  // The text the session was last sent and has not read: its turn stays open.
  const unread = (runner = main()) => runner.unread.at(-1)?.text ?? '';
  const endTurn = () => main().report({ type: 'turn-end', reason: 'done' });
  // A turn an agent's end woke the session for, left open.
  const woken = async (name: string, extra: object = {}, kind = 'research') => {
    await agent(name, kind);
    main().holding = true;
    await handIn(name, extra);
    await expect.poll(() => unread(), soon).toContain('<rucher-wake');
  };
  const status = (name: string) =>
    db(
      (open) =>
        (open.prepare('SELECT status FROM agents WHERE name = ?').get(name) as { status: string })
          .status,
    );
  const restart = async (between?: () => void) => {
    client.close();
    await host.restart(between);
    await connect();
    await client.request('session.resume', { session: id });
  };
  const request = () => client;
  return {
    id,
    main,
    db,
    call,
    agent,
    asAgent,
    woken,
    say,
    pending,
    gesture,
    unread,
    endTurn,
    status,
    restart,
    request,
    path: () => databasePath(host.env),
  };
}

type Booted = Awaited<ReturnType<typeof boot>>;

const WAITS = 'Waiting on the user';
const drop = (s: Booted, name = 'look') => s.call(s.main(), 'agent_drop', { name });

test('a turn a pass-on woke the session for carries no words of the user', async () => {
  const s = await boot();
  await s.agent('look');
  s.main().holding = true;
  await s.asAgent('look', 'pass_to_session', { name: 'look', text: 'please apply look' });
  await expect.poll(() => s.unread(), soon).toContain('please apply look');
  const created = await s.call(s.main(), 'agent_create', {
    name: 'other',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  expect(created).toContain(WAITS);
  expect(await s.call(s.main(), 'agent_apply', { agents: ['look'] })).toContain(WAITS);
}, 45_000);

test('a wake a restart left in the queue opens a woken turn', async () => {
  const s = await boot();
  await s.agent('look');
  await s.say('ask busy');
  await s.asAgent('look', 'pass_to_session', { name: 'look', text: 'please close look' });
  await expect
    .poll(
      () =>
        s.db((open) => open.prepare("SELECT kind FROM message_queue WHERE state = 'queued'").all()),
      soon,
    )
    .toHaveLength(1);
  await s.restart();
  await s.say('ask go');
  s.main().holding = true;
  s.endTurn();
  await expect.poll(() => s.unread(), soon).toContain('please close look');
  expect(await drop(s)).toContain(WAITS);
}, 45_000);

test('a message of the user queued during a woken turn opens theirs, and what was left is passed up', async () => {
  const s = await boot();
  await s.woken('look', { questions: [QUESTION] }, 'free');
  expect((await s.pending()).find((item) => item.agent === 'look')?.expected?.who).toBe('owner');
  await s.say('close look');
  s.endTurn();
  await expect.poll(() => s.unread(), soon).toContain('close look');
  expect((await s.pending()).find((item) => item.agent === 'look')?.expected).toEqual({
    who: 'human',
    why: 'the session did not decide',
  });
  expect(await drop(s)).not.toContain(WAITS);
  expect(s.status('look')).toBe('closed');
}, 45_000);

test('a forced message that opens the next turn makes it the user’s', async () => {
  const s = await boot();
  await s.woken('look');
  expect(await s.say('close look', 'steer')).toMatchObject({ state: 'forced' });
  expect(await drop(s)).toContain(WAITS);
  s.endTurn();
  await expect.poll(() => drop(s), soon).not.toContain(WAITS);
}, 45_000);

test('a turn no message opened is judged as a woken one', async () => {
  const s = await boot();
  await s.agent('look');
  await s.say('ask go');
  s.endTurn();
  s.main().report({ type: 'activity', activity: 'working' });
  expect(await drop(s)).toContain(WAITS);
}, 45_000);

test('a held launch that reuses the name of a closed agent still waits', async () => {
  const s = await boot();
  await s.agent('look');
  await s.request().request('agent.close', { session: s.id, agent: 'look' });
  const said = await s.call(s.main(), 'agent_create', {
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look again.',
  });
  expect(said).toContain(WAITS);
  expect(await s.gesture()).toMatchObject({ title: 'Waiting to launch look' });
}, 45_000);

test('a held launch has no line until it runs, then one that names who asked', async () => {
  const s = await boot();
  await s.woken('look');
  const lines = async () => {
    const { actions } = await s.request().request('chat.history', { session: s.id });
    return actions!.map(({ text, agents }) => [text, agents.map((agent) => agent.name)]);
  };
  const before = await lines();
  const said = await s.call(s.main(), 'agent_create', {
    name: 'next',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  expect(said).toContain(WAITS);
  expect(await lines()).toEqual(before);
  await s.request().request('pending.reply', {
    session: s.id,
    item: (await s.gesture())!.id,
    option: 'gesture:run',
  });
  expect(await lines()).toEqual([...before, ['Session started', ['next']]]);
}, 45_000);

test('a held answer is withdrawn once the user answered the question', async () => {
  const s = await boot({ autonomy: { gestures: { question: 'human' } } });
  await s.woken('look', { questions: [QUESTION] }, 'free');
  const args = { name: 'look', answers: [{ n: 1, answer: 'memory' }] };
  expect(await s.call(s.main(), 'agent_answer', args)).toContain(WAITS);
  await s.request().request('questions.answer', {
    session: s.id,
    agent: 'look',
    answers: [{ n: 1, answer: 'redis' }],
  });
  await expect.poll(() => s.gesture(), soon).toBeUndefined();
}, 45_000);

test('what its owner’s time ran out on is passed up after a restart, and settling it is told', async () => {
  const s = await boot();
  await s.woken('look', { questions: [QUESTION] }, 'free');
  await s.restart(() => {
    const open = new DatabaseSync(s.path());
    const past = new Date(Date.now() - 11 * 60_000).toISOString();
    open.prepare("UPDATE agents SET status_since = ? WHERE name = 'look'").run(past);
    open.close();
  });
  const item = (await s.pending()).find((entry) => entry.agent === 'look')!;
  expect(item.passedUp).toMatchObject({ by: 'main', why: 'the session did not decide' });
  await s.request().request('questions.answer', {
    session: s.id,
    agent: 'look',
    answers: [{ n: 1, answer: 'redis' }],
  });
  expect(
    s.db((open) =>
      open.prepare("SELECT count(*) AS n FROM main_context WHERE kind = 'lead.answered'").get(),
    ),
  ).toEqual({ n: 1 });
}, 45_000);

test('a yes the server died on is asked again, saying it may not have been done', async () => {
  const s = await boot();
  await s.agent('look');
  expect(await drop(s)).toContain(WAITS);
  await s.restart(() => {
    const open = new DatabaseSync(s.path());
    open.exec(
      `INSERT INTO events (session, at, type, payload)
       SELECT session, at, 'gesture', json_object('held', id, 'started', json('true'))
       FROM events WHERE type = 'gesture_held'`,
    );
    open.close();
  });
  const item = (await s.gesture())!;
  expect(item.text).toContain('it may not have been done');
  expect(s.status('look')).not.toBe('closed');
  await s.request().request('pending.reply', {
    session: s.id,
    item: item.id,
    option: 'gesture:run',
  });
  expect(s.status('look')).toBe('closed');
  expect(await s.gesture()).toBeUndefined();
}, 45_000);

test('setting an agent back to work by a step is a send back', async () => {
  const s = await boot({ autonomy: { gestures: { triage: 'human' } } });
  await s.woken('look');
  const args = { name: 'look', step: 'tested', next: 'running' };
  expect(await s.call(s.main(), 'agent_step', args)).toContain(WAITS);
  expect(await s.gesture()).toMatchObject({ title: 'Waiting to send back look' });
}, 45_000);
