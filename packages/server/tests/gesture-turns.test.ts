import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test } from 'vite-plus/test';
import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { harnessDialect, openCarnetStore, registerHarness } from '@rucher/core';
import { connectOrSpawn } from '@rucher/protocol/node';
import { databasePath, rucherPaths } from '@rucher/system';
import { bootHost } from './bare-host.ts';
import { fakeHarness, type FakeRunner } from './fake-harness.ts';

registerHarness({ ...harnessDialect(), id: 'grok-build' });

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const soon = { timeout: 8_000 };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const QUESTION = { text: 'Which store?', recommendation: 'redis' };

type HarnessName = 'claude-code' | 'grok-build';

// A second harness that forks nothing, as Grok Build.
function otherHarness() {
  const other = fakeHarness();
  return Object.assign(other, {
    id: 'grok-build' as const,
    capabilities: { ...other.capabilities, fork: false },
    models: () => Promise.resolve([{ id: 'grok-4.7', default: true }]),
  });
}

async function boot(
  config: object = {},
  resumeCut = true,
  harnessName: HarnessName = 'claude-code',
) {
  const other = harnessName === 'grok-build' ? otherHarness() : undefined;
  const host = await bootHost(
    { waves: { launch: 'auto' }, ...config },
    { wakeDelayMs: 150, resumeCut, ...(other ? { otherHarnesses: () => [other] } : {}) },
  );
  const harness = other ?? host.harness;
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
    ...(other ? { harness: harnessName } : {}),
  });
  const id = session.id;
  const main = () => harness.runners.findLast((runner) => !runner.opts.agent)!;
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
  const agent = async (name: string, kind = 'research', job?: string) => {
    const { agent: created } = await client.request('agent.create', {
      session: id,
      name,
      task: 't',
      kind,
      mode: 'cold',
      mission: 'Look.',
      ...(job ? { job } : {}),
    });
    const find = () => harness.runners.findLast((item) => item.opts.agent?.id === created.id);
    await expect.poll(() => find()?.sent.length ?? 0, soon).toBeGreaterThan(0);
    return find()!;
  };
  const runnersOf = (name: string) => {
    const row = db((open) => open.prepare('SELECT id FROM agents WHERE name = ?').get(name));
    return harness.runners.filter((item) => row && item.opts.agent?.id === row.id);
  };
  // The one step of a job the user asked for, which the session leads.
  const stepAgent = async (name: string, kind = 'free') => {
    const brief = { goal: 'g', why: 'w', done: 'd' };
    const steps = [{ id: 's1', title: name, kind, mode: 'cold', brief }];
    await say(`call job_start ${JSON.stringify({ title: name, words: 'do it', steps })}`);
    const find = () => runnersOf(name).at(-1);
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
  const woken = async (
    name: string,
    extra: object = {},
    kind = 'research',
    start: (name: string, kind: string) => Promise<unknown> = agent,
  ) => {
    await start(name, kind);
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
    stepAgent,
    runnersOf,
    asAgent,
    handIn,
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
    harness,
    env: host.env,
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
  expect(await drop(s)).toContain(WAITS);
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
  await s.woken('look', { questions: [QUESTION] }, 'free', s.stepAgent);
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

test('a woken turn closes an agent whose work leaves nothing to decide', async () => {
  const s = await boot();
  await s.woken('look');
  expect(await drop(s)).not.toContain(WAITS);
  expect(s.status('look')).toBe('closed');
}, 45_000);

test('a woken turn does not close an agent at work on a later message', async () => {
  const s = await boot();
  await s.woken('look');
  await s.request().request('chat.send', {
    session: s.id,
    target: { to: 'agent', name: 'look' },
    text: 'ask busy',
  });
  expect(s.status('look')).toBe('review');
  expect(await drop(s)).toContain(WAITS);
}, 45_000);

test('a forced message that opens the next turn makes it the user’s', async () => {
  const s = await boot();
  await s.woken('look', { questions: [QUESTION] }, 'free');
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

test('a held launch is withdrawn once its agent was launched another way', async () => {
  const s = await boot();
  await s.woken('look');
  const launch = { name: 'next', task: 't', kind: 'research', mode: 'cold', mission: 'Look.' };
  expect(await s.call(s.main(), 'agent_create', launch)).toContain(WAITS);
  const { id } = (await s.gesture())!;
  await s.agent('next');
  await expect.poll(() => s.gesture(), soon).toBeUndefined();
  await expect(
    s.request().request('pending.reply', { session: s.id, item: id, option: 'gesture:run' }),
  ).rejects.toThrow('no longer waits');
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

for (const restarted of [false, true]) {
  const when = restarted ? ', after a restart' : '';
  test(`a close the session asked and the user refused leaves them its report${when}`, async () => {
    // A close of work with nothing left runs unless the user chose to be asked.
    const s = await boot({ autonomy: { gestures: { launch: 'human' } } }, false);
    await s.agent('look', 'research', 'Carts');
    s.main().holding = true;
    await s.handIn('look');
    await expect.poll(() => s.unread(), soon).toContain('<rucher-wake');
    expect(await drop(s)).toContain(WAITS);
    if (restarted) await s.restart();
    const notices: string[] = [];
    s.request().on('attention', ({ agent }) => agent && notices.push(agent));
    await s.request().request('state.subscribe', {});
    expect((await session(s)).waitingCount).toBe(1);

    await s.request().request('pending.reply', {
      session: s.id,
      item: (await s.gesture())!.id,
      option: 'gesture:refuse',
    });

    expect((await s.pending()).find((item) => item.agent === 'look')).toMatchObject({
      type: 'report',
      expected: { who: 'human' },
      passedUp: { by: 'main' },
    });
    expect((await session(s)).waitingCount).toBe(1);
    await expect.poll(() => notices, soon).toContain('look');
  }, 60_000);
}

test('a held launch and a failed turn are each notified once', async () => {
  const s = await boot();
  await s.woken('look');
  const notices: string[] = [];
  await s.request().request('state.subscribe', {});
  s.request().on('attention', ({ title, body }) => notices.push(`${title}: ${body}`));
  const launch = { name: 'next', task: 't', kind: 'research', mode: 'cold', mission: 'Look.' };
  expect(await s.call(s.main(), 'agent_create', launch)).toContain(WAITS);
  const held = 'Waiting on you: Waiting to launch next';
  await expect.poll(() => notices.filter((notice) => notice === held), soon).toHaveLength(1);

  s.main().report({ type: 'turn-end', reason: 'failed' });

  const failed = 'Turn failed: cart';
  await expect.poll(() => notices.filter((notice) => notice === failed), soon).toHaveLength(1);
  expect(notices.filter((notice) => notice === held)).toHaveLength(1);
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
  await s.woken('look', { questions: [QUESTION] }, 'free', s.stepAgent);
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

const answerOf = (s: Booted, name: string) =>
  s.db((open) =>
    open
      .prepare(
        `SELECT answer, answered_by AS by FROM agent_questions
         JOIN agents ON agents.id = agent_id WHERE name = ?`,
      )
      .get(name),
  );

for (const harness of ['claude-code', 'grok-build'] as const) {
  test(`a planner’s question is the user’s at once, whatever a woken ${harness} session does`, async () => {
    const s = await boot({}, true, harness);
    const notices: string[] = [];
    s.request().on('attention', ({ agent }) => agent && notices.push(agent));
    await s.request().request('state.subscribe', {});
    await s.woken('ttl', { questions: [QUESTION] }, 'plan');
    const question = async () => (await s.pending()).find((item) => item.type === 'question');
    expect((await question())?.expected).toEqual({
      who: 'human',
      why: 'no approved step covers the question',
    });
    await expect.poll(() => notices, soon).toContain('ttl');
    expect(s.unread()).toContain('ttl asks the human');

    const answers = [{ n: 1, answer: 'redis' }];
    expect(await s.call(s.main(), 'agent_answer', { name: 'ttl', answers })).toContain(WAITS);
    const back = { name: 'ttl', text: 'Take redis' };
    expect(await s.call(s.main(), 'agent_modify', back)).toContain(WAITS);
    const step = { name: 'ttl', step: 'answered', next: 'running' };
    expect(await s.call(s.main(), 'agent_step', step)).toContain(WAITS);
    expect(answerOf(s, 'ttl')).toEqual({ answer: null, by: null });
    expect(s.status('ttl')).toBe('answer');
    expect((await question())?.expected?.who).toBe('human');

    await s.request().request('questions.answer', {
      session: s.id,
      agent: 'ttl',
      answers: [{ n: 1, answer: 'memory' }],
    });
    const told = () =>
      s
        .runnersOf('ttl')
        .flatMap((runner) => runner.sent.map(({ text }) => text))
        .join('\n');
    await expect.poll(told, soon).toContain('1. memory (answered by the user)');
    expect(told()).not.toContain('Take redis');
    await expect.poll(() => s.gesture(), soon).toBeUndefined();
  }, 60_000);

  test(`a woken ${harness} session answers for a step of the job it leads, by its name`, async () => {
    const s = await boot({}, true, harness);
    await s.woken('look', { questions: [QUESTION] }, 'free', s.stepAgent);
    expect((await s.pending()).find((item) => item.agent === 'look')?.expected?.who).toBe('owner');
    const answers = [{ n: 1, answer: 'memory' }];
    expect(await s.call(s.main(), 'agent_answer', { name: 'look', answers })).not.toContain(WAITS);
    expect(answerOf(s, 'look')).toEqual({ answer: 'memory', by: 'session' });
  }, 45_000);
}

test('in a turn the user started, the session records their answer', async () => {
  const s = await boot();
  await s.agent('ttl', 'plan');
  await s.handIn('ttl', { questions: [QUESTION] });
  await expect.poll(() => s.status('ttl'), soon).toBe('answer');
  const args = { name: 'ttl', answers: [{ n: 1, answer: 'memory' }] };
  await s.say(`call agent_answer ${JSON.stringify(args)}`);
  await expect.poll(() => answerOf(s, 'ttl'), soon).toEqual({ answer: 'memory', by: 'relayed' });
}, 45_000);

const NAMES = ['look', 'read', 'scan'];

const session = async (s: Booted) =>
  (await s.request().request('state.snapshot', {})).workspaces
    .flatMap((workspace) => workspace.sessions)
    .find((one) => one.id === s.id)!;

// Three reports of one job, handed in while the session's woken turn stays open.
// With a question each, reading a report leaves something to decide.
async function threeReports(asked = false, resumeCut = true) {
  const s = await boot({}, resumeCut);
  const called: string[] = [];
  s.request().on('attention', (payload) => {
    if (payload.agent) called.push(payload.agent);
  });
  await s.request().request('state.subscribe', {});
  for (const name of NAMES) await (asked ? s.stepAgent(name) : s.agent(name, 'research', 'Carts'));
  s.main().holding = true;
  for (const name of NAMES) await s.handIn(name, asked ? { questions: [QUESTION] } : {});
  const status = asked ? 'answer' : 'review';
  await expect.poll(() => NAMES.map(s.status), soon).toEqual([status, status, status]);
  await expect.poll(() => s.unread(), soon).toContain('<rucher-wake');
  return { s, called };
}

const forSession = async (s: Booted) => {
  const view = await session(s);
  return {
    waiting: view.waiting.map((one) => one.name),
    count: view.waitingCount,
    entries: view.entries,
    agents: view.agents.map((one) => [one.expected, one.actionText]),
  };
};

test('reports the session leads never wait on the user, before or after a restart', async () => {
  // Resumed, the cut turn would read the reports and close them.
  const { s, called } = await threeReports(false, false);
  const owned = {
    waiting: [],
    count: 0,
    entries: [],
    agents: NAMES.map(() => ['session', '→ session']),
  };
  expect(await forSession(s)).toEqual(owned);
  expect((await s.pending()).map((item) => item.expected?.who)).toEqual([
    'owner',
    'owner',
    'owner',
  ]);
  await pause(400);
  expect(called).toEqual([]);
  // What a terminal reads of the same Carnet.
  const store = openCarnetStore({ env: s.env });
  const carnet = store.workspace('shop');
  const printed = carnet.status.sections(carnet.sessions.require(s.id));
  const digest = carnet.status.digest(carnet.sessions.require(s.id))!;
  store.close();
  const [, asked] = digest.split('Waiting on the session\n');
  for (const name of NAMES) expect(asked).toMatch(new RegExp(` ${name} +inject`));
  expect(digest).not.toContain('→ session');
  expect(digest).not.toContain('Waiting on the user');
  expect(printed).toContain('Waiting on you\n  nothing');
  expect(printed.match(/→ session/g)).toHaveLength(3);
  // A turn that ends has read the reports, which closes them.
  await s.restart(() => (s.harness.holdMains = true));
  expect(await forSession(s)).toEqual(owned);
}, 60_000);

test('what the session leaves at the end of its turn reaches the user, with why', async () => {
  const { s, called } = await threeReports(true);
  // The wake tells one end; the next turn ends the others.
  await expect
    .poll(async () => {
      s.endTurn();
      return (await session(s)).waitingCount;
    }, soon)
    .toBe(3);
  const view = await session(s);
  expect(view.waiting.map((one) => one.name).sort()).toEqual(NAMES);
  expect(view.agents.map((one) => one.expected)).toEqual([undefined, undefined, undefined]);
  expect(view.pending.map((item) => item.expected?.why)).toEqual(
    NAMES.map(() => 'the session did not decide'),
  );
  await expect.poll(() => [...called].sort(), soon).toEqual(NAMES);
  await s.restart();
  expect((await session(s)).waitingCount).toBe(3);
}, 60_000);

test('a session that is closed leaves its reports to the user', async () => {
  const { s } = await threeReports();
  await s.request().request('session.close', { session: s.id });
  await expect.poll(async () => (await session(s)).waitingCount, soon).toBe(3);
}, 60_000);

test('the session reads that a hand-in of its job waits on it, and one outside any job on the human', async () => {
  const s = await boot();
  await s.agent('look', 'research', 'Carts');
  await s.agent('read');
  s.db((open) => open.exec("UPDATE agents SET job = NULL WHERE name = 'read'"));
  s.main().holding = true;
  await s.handIn('look');
  await s.handIn('read');
  const read = () =>
    s
      .main()
      .sent.map((input) => input.text)
      .join('\n');
  await expect
    .poll(() => {
      s.endTurn();
      return read();
    }, soon)
    .toMatch(/agent read [^\n]*ended[\s\S]*<rucher-wake ends="[^"]*read:/);
  expect(read()).toMatch(/agent look [^\n]*ended · review · waits on you$/m);
  expect(read()).toMatch(/agent read [^\n]*ended · review · waits on the human$/m);
  expect(read()).toContain(
    'look waits on you: read each report, then answer, triage or send back.',
  );
  expect(read()).not.toMatch(/read waits? on you|and read wait on you/);
}, 45_000);

test('a turn of the session that failed leaves all its reports to the user at once', async () => {
  const { s, called } = await threeReports();
  expect((await session(s)).waitingCount).toBe(0);
  s.main().report({ type: 'turn-end', reason: 'failed' });
  await expect.poll(async () => (await session(s)).waitingCount, soon).toBe(3);
  await expect.poll(() => [...called].sort(), soon).toEqual(NAMES);
}, 60_000);

test('a setting that makes held reports the user’s says so at once', async () => {
  const { s, called } = await threeReports();
  const config = join(rucherPaths(s.env).config, 'config.json');
  const before = existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')) : {};
  writeFileSync(config, JSON.stringify({ ...before, autonomy: { gestures: { triage: 'human' } } }));
  await expect.poll(() => [...called].sort(), soon).toEqual(NAMES);
  expect((await session(s)).waitingCount).toBe(3);
}, 60_000);

test('a session whose process ends on its own calls the user to each report it held', async () => {
  const { s, called } = await threeReports();
  // What the hand-ins wrote is read by now: only the death is left to call from.
  await pause(500);
  await s.main().close();
  await expect.poll(async () => (await session(s)).waitingCount, soon).toBe(3);
  await expect.poll(() => [...called].sort(), soon).toEqual(NAMES);
}, 60_000);

test('a read-only agent asked to write a file is said at the launch to be refused', async () => {
  const s = await boot();
  await s.say('ask go');
  const created = await s.call(s.main(), 'agent_create', {
    name: 'note',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Put the state in /tmp/current/status.md.',
  });
  expect(created).toContain('refused a write to /tmp/current/status.md');
}, 45_000);
