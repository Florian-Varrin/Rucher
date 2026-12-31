import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createWorkspace, endsWakeText, isEndsWake, openCarnetStore } from '@rucher/core';
import { connectOrSpawn } from '@rucher/protocol/node';
import { createMachineMonitor, databasePath } from '@rucher/system';
import { type MainChannel, startServer } from '../src/index.ts';
import { fakeHarness, type FakeRunner } from './fake-harness.ts';
import { roomy } from './roomy.ts';
import { LONG } from '../../system/tests/patience.ts';

const DELAY = 150;
// Two hand-ins fit in it, however loaded the computer.
const TOGETHER = 1000;
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function home() {
  const root = mkdtempSync(join(tmpdir(), 'rucher-wake-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  createWorkspace('shop', { repos: [repo], env });
  return { root, env };
}

async function serve({ root, env }: ReturnType<typeof home>, delay = DELAY) {
  const harness = fakeHarness();
  let channel!: MainChannel;
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: (_store, main) => {
      channel = main;
      return harness;
    },
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    decider: roomy,
    closeTimeoutMs: 1_000,
    wakeDelayMs: delay,
    machine: createMachineMonitor({ sysRoot: join(root, 'no-sys') }),
    log: { path: join(root, 'server.log'), write: () => undefined },
  });
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= server.stop());
  cleanups.unshift(stop);
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  return { harness, client, stop, channel };
}

async function boot(delay = DELAY) {
  const where = home();
  const served = await serve(where, delay);
  const { harness, client } = served;
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const main = harness.runners[0]!;
  const shown: string[] = [];
  client.on('chat.message', (event) => {
    if (event.role === 'user') shown.push(event.text);
  });
  const wakes = () =>
    main.sent.map((input) => input.text).filter((text) => text.includes('<rucher-wake ends='));
  const say = (text: string) =>
    client.request('chat.send', { session: session.id, target: { to: 'main' }, text });
  const agent = async (name: string): Promise<FakeRunner> => {
    const { agent: created } = await client.request('agent.create', {
      session: session.id,
      name,
      task: 't',
      kind: 'research',
      mode: 'cold',
      mission: 'Look.',
    });
    const runner = harness.runners.findLast((item) => item.opts.agent?.id === created.id)!;
    await vi.waitFor(() => expect(runner.sent.length).toBeGreaterThan(0), LONG);
    await settle(20);
    return runner;
  };
  const handIn = (name: string) => {
    const path = join(where.root, `${name}.md`);
    writeFileSync(path, '## For the main\n\n- done\n');
    return client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name },
      text: `call agent_done ${JSON.stringify({ name, report_path: path })}`,
    });
  };
  return { ...served, where, session, main, shown, wakes, say, agent, handIn };
}

const settle = (ms = DELAY * 4) => new Promise((resolve) => setTimeout(resolve, ms));

test('an idle session is woken once by an end, and its woken turn wakes nothing more', async () => {
  const { agent, handIn, wakes, shown } = await boot();
  await agent('look');
  await handIn('look');
  await vi.waitFor(() => expect(wakes()).toHaveLength(1), LONG);
  expect(wakes()[0]).toContain('agent look ');
  expect(wakes()[0]).toContain('ended · review');
  expect(wakes()[0]).toContain('look waits on you');
  await settle();
  expect(wakes()).toHaveLength(1);
  await vi.waitFor(() => expect(shown).toContain('Session woken up · look ended'), LONG);
});

test('ends that arrive together make one turn, one after the other two', async () => {
  const { agent, handIn, wakes, shown } = await boot(TOGETHER);
  await agent('one');
  await agent('two');
  await agent('three');
  await handIn('one');
  await handIn('two');
  await vi.waitFor(() => expect(wakes()).toHaveLength(1), LONG);
  await vi.waitFor(() => expect(shown).toContain('Session woken up · one and two ended'), LONG);
  await settle();
  await handIn('three');
  await vi.waitFor(() => expect(wakes()).toHaveLength(2), LONG);
  await vi.waitFor(() => expect(shown).toContain('Session woken up · three ended'), LONG);
}, 20_000);

test('a working session is woken when its turn ends without having read the end', async () => {
  const { agent, handIn, wakes, say, main } = await boot();
  await agent('look');
  await say('ask go');
  await handIn('look');
  await settle();
  expect(wakes()).toEqual([]);
  main.report({ type: 'turn-end', reason: 'done' });
  await vi.waitFor(() => expect(wakes()).toHaveLength(1), LONG);
});

test('a message of the user takes the end with it: typed meanwhile, or queued', async () => {
  const { agent, handIn, wakes, say, main } = await boot();
  await agent('one');
  await handIn('one');
  await say('hello');
  await settle();
  expect(main.sent.at(-1)!.text).toContain('agent one ');
  expect(wakes()).toEqual([]);

  await agent('two');
  await say('ask go');
  await say('queued');
  await handIn('two');
  await settle();
  main.report({ type: 'turn-end', reason: 'done' });
  await settle();
  expect(main.sent.at(-1)!.text).toMatch(/agent two [\s\S]*queued$/);
  expect(wakes()).toEqual([]);
});

test.each(['a failed turn', 'a dead process'])('%s of an agent wakes the session', async (how) => {
  const { agent, wakes } = await boot();
  const runner = await agent('look');
  if (how === 'a failed turn') runner.report({ type: 'turn-end', reason: 'failed' });
  else await runner.close();
  await vi.waitFor(() => expect(wakes()).toHaveLength(1), LONG);
  expect(wakes()[0]).toContain('agent look ');
  expect(wakes()[0]).toContain('failed:');
});

test('an agent closed before the session is woken wakes nobody', async () => {
  const { agent, handIn, wakes, client, session } = await boot();
  await agent('look');
  const done = vi.fn();
  client.on('agent.done', done);
  await handIn('look');
  await vi.waitFor(() => expect(done).toHaveBeenCalled(), LONG);
  await client.request('agent.close', { session: session.id, agent: 'look' });
  await settle();
  expect(wakes()).toEqual([]);
});

test('a plan approved before the session is woken wakes nobody', async () => {
  const { harness, client, session, where, wakes } = await boot(TOGETHER);
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'csv',
    task: 't',
    kind: 'plan',
    mode: 'cold',
    mission: 'Plan.',
  });
  const runner = () => harness.runners.findLast((item) => item.opts.agent?.id === agent.id)!;
  await vi.waitFor(() => expect(runner().sent.length).toBeGreaterThan(0), LONG);
  const path = join(where.root, 'csv.md');
  writeFileSync(
    path,
    '## Understanding\n\nu\n\n## Plan\n\n```yaml\nsteps:\n  - { id: s1, kind: research, title: t, brief: { goal: g, why: w, done: d } }\n```\n',
  );
  const done = vi.fn();
  client.on('agent.done', done);
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'csv' },
    text: `call agent_done ${JSON.stringify({ name: 'csv', report_path: path })}`,
  });
  await vi.waitFor(() => expect(done).toHaveBeenCalled(), LONG);
  const { items } = await client.request('pending.list', { session: session.id });
  const item = items.find((entry) => entry.agent === 'csv')!;
  await client.request('pending.reply', {
    session: session.id,
    item: item.id,
    option: 'approve:1',
  });
  await settle(TOGETHER * 2);
  expect(wakes()).toEqual([]);

  // Asked something since, its next end is news.
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'csv' },
    text: `call agent_done ${JSON.stringify({ name: 'csv', report_path: path })}`,
  });
  await vi.waitFor(() => expect(wakes()).toHaveLength(1), LONG);
}, 30_000);

test('a stopped session waits for the user', async () => {
  const { agent, handIn, wakes, say, client, session, main } = await boot();
  await agent('look');
  await say('ask go');
  await client.request('chat.interrupt', { session: session.id, target: { to: 'main' } });
  await handIn('look');
  await settle();
  expect(wakes()).toEqual([]);
  await say('go on');
  await settle();
  expect(main.sent.at(-1)!.text).toContain('agent look ');
  expect(wakes()).toEqual([]);
});

test('a closed session is not started, and is woken once it is open again', async () => {
  const { agent, handIn, client, session, harness } = await boot();
  await agent('look');
  const done = vi.fn();
  client.on('agent.done', done);
  await handIn('look');
  await vi.waitFor(() => expect(done).toHaveBeenCalled(), LONG);
  await client.request('session.close', { session: session.id });
  const started = harness.runners.length;
  await settle();
  expect(harness.runners).toHaveLength(started);
  await client.request('session.resume', { session: session.id });
  await vi.waitFor(() => expect(harness.runners.at(-1)!.sent).toHaveLength(1), LONG);
  expect(harness.runners.at(-1)!.sent[0]!.text).toContain('look ended');
});

const woken = (served: Awaited<ReturnType<typeof serve>>) =>
  served.harness.runners
    .flatMap((runner) => runner.sent)
    .map((input) => input.text)
    .filter((text) => text.includes('<rucher-wake ends='));

test('a restart between an end and its wake loses nothing, and tells it once', async () => {
  const booted = await boot(60_000);
  const { agent, handIn, client, session, where } = booted;
  await agent('look');
  const done = vi.fn();
  client.on('agent.done', done);
  await handIn('look');
  await vi.waitFor(() => expect(done).toHaveBeenCalled(), LONG);
  client.close();
  await booted.stop();
  const again = await serve(where);
  await again.client.request('session.resume', { session: session.id });
  await vi.waitFor(() => expect(woken(again)).toHaveLength(1), LONG);
  expect(woken(again)[0]).toContain('look ended');
  again.client.close();
  await again.stop();
  const third = await serve(where);
  await third.client.request('session.resume', { session: session.id });
  await settle();
  expect(woken(third)).toEqual([]);
}, 30_000);

test.each([
  [
    'a blocked step',
    { kind: 'step.blocked', data: { job: 1, step: 's1', reason: 'no', holds: [] } },
    'job 1 stuck',
  ],
  [
    'a finished job',
    { kind: 'job.ready', data: { job: 1, key: 'k', missing: [] } },
    'job 1 finished',
  ],
  ['an answer of the user', { kind: 'gesture.answered', data: { text: 'done' } }, undefined],
  [
    'a gesture of the user',
    { kind: 'agent.unresumed', actor: 'gui', data: { name: 'x', reason: 'no' } },
    undefined,
  ],
])(
  '%s in Carnet: what the session is woken for',
  async (_, line, told) => {
    const booted = await boot();
    const { client, session, where } = booted;
    client.close();
    await booted.stop();
    const store = openCarnetStore({ env: where.env });
    const carnet = store.forSession(session.id);
    carnet.jobs.start(session.id, {
      title: 'Export',
      steps: [
        { id: 's1', title: 'look', kind: 'research', brief: { goal: 'g', why: 'w', done: 'd' } },
      ],
      handover: { words: 'do it', source: 'message' },
    });
    carnet.mainContext.enqueue(session.id, line);
    store.close();
    const again = await serve(where);
    await again.client.request('session.resume', { session: session.id });
    if (told) await vi.waitFor(() => expect(woken(again)[0]).toContain(told), LONG);
    else {
      await settle();
      expect(woken(again)).toEqual([]);
    }
  },
  20_000,
);

// The agent has handed in and the server stopped before its wake; `write` changes Carnet meanwhile.
async function endUnread(
  write?: (
    carnet: ReturnType<ReturnType<typeof openCarnetStore>['forSession']>,
    id: string,
  ) => void,
) {
  const booted = await boot(60_000);
  const { agent, handIn, client, session, where } = booted;
  await agent('look');
  const done = vi.fn();
  client.on('agent.done', done);
  await handIn('look');
  await vi.waitFor(() => expect(done).toHaveBeenCalled(), LONG);
  client.close();
  await booted.stop();
  const store = openCarnetStore({ env: where.env });
  write?.(store.forSession(session.id), session.id);
  store.close();
  const again = await serve(where);
  await again.client.request('session.resume', { session: session.id });
  return { again, session };
}

const WAKE_ROW = endsWakeText([{ name: 'look', how: 'ended' }]);

test('a wake handed out and not read before a restart is sent afresh', async () => {
  const { again } = await endUnread((carnet, id) => {
    carnet.queue.enqueue(id, { id: 'lost', kind: 'wake', text: WAKE_ROW });
    carnet.queue.move('lost', 'forced');
    const lines = carnet.mainContext.pending(id).map((line) => line.id);
    carnet.mainContext.deliver(id, 'message', lines);
  });
  await vi.waitFor(() => expect(woken(again)).toHaveLength(1), LONG);
  expect(woken(again)[0]).toContain('agent look ');
  await settle();
  expect(woken(again)).toHaveLength(1);
}, 20_000);

test('a wake held back by a queued message goes out once it is withdrawn', async () => {
  const { again, session } = await endUnread((carnet, id) => {
    carnet.queue.enqueue(id, { id: 'left', kind: 'message', text: 'left over' });
  });
  await settle();
  expect(woken(again)).toEqual([]);
  await again.client.request('chat.withdraw', { session: session.id, messageId: 'left' });
  await vi.waitFor(() => expect(woken(again)).toHaveLength(1), LONG);
}, 20_000);

test('lines that cannot be taken are woken for once', async () => {
  const { agent, handIn, wakes, where } = await boot();
  await agent('look');
  const db = new DatabaseSync(databasePath(where.env), { timeout: 5_000 });
  db.exec(
    "CREATE TRIGGER untaken BEFORE UPDATE OF delivered_at ON main_context BEGIN SELECT RAISE(ABORT, 'no'); END",
  );
  db.close();
  await handIn('look');
  await vi.waitFor(() => expect(wakes()).toHaveLength(1), LONG);
  await settle(DELAY * 10);
  expect(wakes()).toHaveLength(1);
}, 20_000);

test('a Stop holds after a restart, until the next message', async () => {
  const booted = await boot();
  const { agent, handIn, say, client, session, where } = booted;
  await agent('look');
  await say('ask go');
  await client.request('chat.interrupt', { session: session.id, target: { to: 'main' } });
  await handIn('look');
  await settle();
  client.close();
  await booted.stop();
  const again = await serve(where);
  await again.client.request('session.resume', { session: session.id });
  await settle();
  expect(woken(again)).toEqual([]);
  await again.client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: 'go on',
  });
  await vi.waitFor(
    () => expect(again.harness.runners.at(-1)!.sent.at(-1)!.text).toContain('agent look '),
    LONG,
  );
}, 20_000);

test('a Stop is over once the session comes back from a terminal', async () => {
  const booted = await boot();
  const { agent, handIn, say, client, session, where } = booted;
  await agent('look');
  await say('ask go');
  await client.request('chat.interrupt', { session: session.id, target: { to: 'main' } });
  await handIn('look');
  await settle();
  client.close();
  await booted.stop();
  const store = openCarnetStore({ env: where.env });
  store.forSession(session.id).sessions.setInterface(session.id, 'claude-code', 'claude-code');
  store.close();
  const again = await serve(where);
  await again.client.request('session.resume', { session: session.id, takeOver: true });
  await vi.waitFor(() => expect(woken(again)).toHaveLength(1), LONG);
}, 20_000);

test('an agent that does not start wakes the session', async () => {
  const { wakes, client, session, harness } = await boot();
  harness.startError = new Error('no process');
  await client.request('agent.create', {
    session: session.id,
    name: 'look',
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: 'Look.',
  });
  await vi.waitFor(() => expect(wakes()).toHaveLength(1), LONG);
  expect(wakes()[0]).toContain('failed: did not start: no process');
});

test('an agent that sets itself blocked wakes the session once a turn, with its reason', async () => {
  const { agent, wakes, shown, client, session, where } = await boot(TOGETHER);
  await agent('look');
  const tell = (...calls: string[]) =>
    client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name: 'look' },
      text: calls.join('\n'),
    });
  const call = (tool: string, args: Record<string, unknown>) =>
    `call ${tool} ${JSON.stringify(args)}`;
  const block = call('agent_update', { name: 'look', status: 'blocked', note: 'no network' });
  const path = join(where.root, 'look.md');
  writeFileSync(path, '## For the main\n\n- stuck\n\n## Blocked\n\n- no network\n');
  const handIn = (cause: string) =>
    call('agent_done', {
      name: 'look',
      report_path: path,
      blocked: { on: 'environment', cause, tried: 'twice' },
    });
  await tell(block, block, handIn('no network'));
  await vi.waitFor(() => expect(wakes()).toHaveLength(1), LONG);
  expect(wakes()[0]).toContain('blocked: no network');
  await vi.waitFor(() => expect(shown).toContain('Session woken up · look blocked'), LONG);
  await settle(TOGETHER * 2);
  expect(wakes()).toHaveLength(1);
  await tell(handIn('no key'));
  await vi.waitFor(() => expect(wakes()).toHaveLength(2), LONG);
  expect(wakes()[1]).toContain('no key');
});

test('a block the session sets on an agent wakes nobody', async () => {
  const { agent, wakes, say } = await boot();
  await agent('look');
  await say(`call agent_update ${JSON.stringify({ name: 'look', status: 'blocked' })}`);
  await settle();
  expect(wakes()).toEqual([]);
});

test('an end a compaction took wakes the session when the turn ends without output', async () => {
  const { agent, handIn, wakes, say, main, session, channel, client } = await boot();
  await agent('look');
  await say('ask go');
  const done = vi.fn();
  client.on('agent.done', done);
  await handIn('look');
  await vi.waitFor(() => expect(done).toHaveBeenCalled(), LONG);
  expect(channel.context(session.id, 'compaction')).toContain('agent look ');
  await settle();
  main.report({ type: 'turn-end', reason: 'done' });
  await vi.waitFor(() => expect(wakes()).toHaveLength(1), LONG);
});

test('an agent that fails again after a message wakes the session again', async () => {
  const { agent, wakes, shown, client, session } = await boot();
  const runner = await agent('look');
  runner.report({ type: 'turn-end', reason: 'failed' });
  await vi.waitFor(() => expect(wakes()).toHaveLength(1), LONG);
  await vi.waitFor(() => expect(shown).toContain('Session woken up · look failed'), LONG);
  await settle();
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'fail again',
  });
  await vi.waitFor(() => expect(wakes()).toHaveLength(2), LONG);
});

test('an agent that dies again, its first death still unread, wakes the session', async () => {
  const { agent, wakes, client, session, harness } = await boot();
  const runner = await agent('look');
  await runner.close();
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'ask go',
  });
  await settle();
  expect(wakes()).toEqual([]);
  const resumed = harness.runners.at(-1)!;
  expect(resumed).not.toBe(runner);
  await resumed.close();
  await vi.waitFor(() => expect(wakes()).toHaveLength(1), LONG);
});

test('a finished agent asked something wakes the session for its hand-in once it stops', async () => {
  const { agent, handIn, wakes, client, session, harness } = await boot(TOGETHER);
  await agent('look');
  const done = vi.fn();
  client.on('agent.done', done);
  await handIn('look');
  await vi.waitFor(() => expect(done).toHaveBeenCalled(), LONG);
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'look' },
    text: 'ask why',
  });
  await settle(TOGETHER * 1.5);
  expect(wakes()).toEqual([]);
  harness.runners.at(-1)!.report({ type: 'turn-end', reason: 'done' });
  await vi.waitFor(() => expect(wakes()).toHaveLength(1), LONG);
  expect(wakes()[0]).toContain('look ended');
  await settle(TOGETHER * 1.5);
  expect(wakes()).toHaveLength(1);
});

test('a block, then work again, then a block in one turn wakes twice', async () => {
  const { agent, wakes } = await boot();
  const runner = await agent('look');
  const mcp = await runner['connect']();
  const update = (status: string, note: string) =>
    mcp.callTool({ name: 'agent_update', arguments: { name: 'look', status, note } });
  await update('blocked', 'no network');
  await vi.waitFor(() => expect(wakes()).toHaveLength(1), LONG);
  await update('blocked', 'no network');
  await settle();
  expect(wakes()).toHaveLength(1);
  await update('running', 'going on');
  await update('blocked', 'no key');
  await vi.waitFor(() => expect(wakes()).toHaveLength(2), LONG);
  expect(wakes()[1]).toContain('no key');
});

test('a wake tells the session to decide only what is its own to judge', () => {
  const look = { name: 'look', how: 'ended' as const };
  expect(endsWakeText([look])).toContain('decide nothing');
  const mixed = endsWakeText([look, { name: 'scan', how: 'ended', yours: true }]);
  expect(mixed).toContain('scan waits on you');
  expect(mixed).toContain('For the rest, say in one or two lines what is ready');
  expect(mixed).toContain('Leave any choice the human kept for themselves');
  const asks = endsWakeText([{ ...look, asks: true }]);
  expect(asks).toContain('look asks the human, who sees the question: do not answer it');
  expect(isEndsWake(asks)).toBe(true);
});
