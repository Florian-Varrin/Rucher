import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { connectOrSpawn } from '@rucher/protocol/node';
import { openCarnetStore, pointsDecider } from '@rucher/core';
import { databasePath, type MachineMonitor } from '@rucher/system';
import { Leaders } from '../src/leaders.ts';
import { bootHost } from './bare-host.ts';
import type { FakeRunner } from './fake-harness.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const step = (id: string, title: string, more = '') =>
  `  - { id: ${id}, title: ${title}, kind: research, brief: { goal: g, why: w, done: d }${more} }`;
const plan = (...steps: string[]) =>
  `## Understanding\n\nu\n\n## Plan\n\n\`\`\`yaml\nsteps:\n${steps.join('\n')}\n\`\`\`\n`;
const TWO = plan(step('s1', 'alpha'), step('s2', 'bravo'));
// A later step reads both reports, so reading one does not close its agent.
const KEPT = plan(
  step('s1', 'alpha'),
  step('s2', 'bravo'),
  step('s3', 'carol', ', deps: [s1, s2]'),
);

const soon = { timeout: 8_000 };

const idleMachine = (): MachineMonitor => ({
  start: () => undefined,
  stop: () => undefined,
  sample: () => Promise.resolve(),
  reading: () => ({
    at: Date.now(),
    processors: 8,
    memory: { total: 100, available: 80 },
    sensors: [],
  }),
  heldFor: () => 0,
  aboveFor: () => 0,
  track: () => undefined,
  usage: () => [],
  trackCommand: () => {},
  useOf: () => undefined,
  commands: () => [],
  onReading: () => () => undefined,
});
const quiet = () => new Promise((resolve) => setTimeout(resolve, 700));

interface Row {
  id: number;
  name: string;
  job: number;
  status: string;
  harness_ref: string | null;
  stop_cause: string | null;
}

async function boot({
  talk = true,
  fork = true,
  closeTimeoutMs = 1_000,
  points = 0,
  equivalents = {} as Record<string, string>,
  // Whether the server resumes by itself what it was running when it stopped.
  resumeCut = true,
} = {}) {
  // With points, the plain rule decides who starts, on a quiet made-up computer.
  const host = await bootHost(
    {
      waves: { launch: 'auto' },
      tokens: { equivalents },
      ...(points ? { machine: { points } } : {}),
    },
    {
      wakeDelayMs: 250,
      closeTimeoutMs,
      resumeCut,
      ...(points ? { decider: pointsDecider, machine: idleMachine() } : {}),
    },
  );
  cleanups.push(() => host.stop());
  host.harness.capabilities.fork = fork;
  if (equivalents['claude-code/none']) {
    host.harness.models = () => Promise.resolve([{ id: 'haiku', resolved: 'claude-haiku-4-5' }]);
  }
  let client: Awaited<ReturnType<typeof connectOrSpawn>>;
  const connect = async () => {
    client = await connectOrSpawn({
      socketPath: host.socketPath,
      clientInfo: { name: 'test' },
    });
  };
  await connect();
  cleanups.unshift(() => client.close());
  const { session } = await client!.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const id = session.id;
  const db = <T>(run: (db: DatabaseSync) => T): T => {
    const open = new DatabaseSync(databasePath(host.env), { timeout: 5_000 });
    try {
      return run(open);
    } finally {
      open.close();
    }
  };
  const rows = (where: string) =>
    db((open) => open.prepare(`SELECT * FROM agents WHERE ${where}`).all() as unknown as Row[]);
  const leads = () => rows("role = 'orchestrator' ORDER BY id");
  const lead = () => leads().at(-1)!;
  const agent = (name: string) => rows(`name = '${name}'`).at(-1)!;
  const owner = () =>
    db((open) => (open.prepare('SELECT owner FROM jobs').get() as { owner: string }).owner);
  const runnersOf = (name: string) => {
    const found = agent(name)?.id;
    return host.harness.runners.filter((runner) => runner.opts.agent?.id === found);
  };
  const sent = (name: string) =>
    runnersOf(name).flatMap((runner) => runner.sent.map((input) => input.text));
  const wakes = () => sent(lead().name).filter((text) => text.startsWith('<rucher-wake'));
  const main = () => host.harness.runners.find((runner) => !runner.opts.agent)!;
  const say = (text: string, name?: string) =>
    client.request('chat.send', {
      session: id,
      target: name ? { to: 'agent', name } : { to: 'main' },
      text,
    });
  const pending = async () => (await client.request('pending.list', { session: id })).items;
  const reply = (item: string, option: string) =>
    client.request('pending.reply', { session: id, item, option });
  const started = (name: string) =>
    expect.poll(() => runnersOf(name).length, soon).toBeGreaterThan(0);
  const handIn = async (name: string, extra: object = {}, report = 'Done.\n') => {
    const path = host.write(name, report);
    await say(`call agent_done ${JSON.stringify({ name, report_path: path, ...extra })}`, name);
    await expect.poll(() => agent(name).status, soon).not.toBe('running');
  };
  const approve = async (
    content = TWO,
    {
      name = 'ttl',
      job,
      before,
      typed,
    }: { name?: string; job?: number; before?: () => unknown; typed?: string } = {},
  ) => {
    if (talk) await say('hello');
    await client.request('agent.create', {
      session: id,
      name,
      task: 'Plan the ttl',
      kind: 'plan',
      mode: 'cold',
      mission: 'Plan the ttl',
      ...(job ? { job } : {}),
      ...(typed ? { typed } : {}),
    });
    await started(name);
    await handIn(name, {}, content);
    await before?.();
    const item = (await pending()).find((entry) => entry.agent === name)!;
    await reply(item.id, 'approve:1');
  };
  // The orchestrator has had its first turn and rests.
  const led = async (content = TWO) => {
    await approve(content);
    await expect.poll(() => runnersOf(lead().name)[0]?.closed, soon).toBe(true);
    await started('alpha');
  };
  // The session stays closed; `between` changes Carnet while no server runs.
  const reboot = async (between?: () => void) => {
    client.close();
    await host.restart(between);
    await connect();
  };
  const restart = async () => {
    await reboot();
    await client.request('session.resume', { session: id });
  };
  // Runs tools as the orchestrator and answers what it read.
  const call = async (name: string, args: object) => {
    const replies: string[] = [];
    const off = client.on('chat.message', (message) => {
      if (message.agent === lead().name && message.role === 'assistant') replies.push(message.text);
    });
    await say(`call ${name} ${JSON.stringify(args)}`, lead().name);
    await expect.poll(() => replies.length, soon).toBeGreaterThan(0);
    off();
    return replies.join('\n');
  };
  return {
    client: () => client,
    host,
    id,
    db,
    rows,
    leads,
    lead,
    agent,
    owner,
    runnersOf,
    sent,
    wakes,
    main,
    say,
    pending,
    reply,
    started,
    handIn,
    approve,
    led,
    restart,
    reboot,
    call,
  };
}

test('approving several steps gives the job one orchestrator, a fork of the session', async () => {
  const s = await boot();
  await s.led();
  expect(s.leads()).toHaveLength(1);
  expect(s.owner()).toBe('orchestrator');
  const [runner] = s.runnersOf(s.lead().name);
  expect(runner!.forkedFrom).toBeDefined();
  expect(runner!.sent[0]!.text).toContain('the orchestrator of job');
  expect(runner!.sent[0]!.text).toContain('- s2 (research');
  await quiet();
  // What the scheduler does alone wakes nobody.
  expect(s.wakes()).toEqual([]);
  expect((await s.pending()).filter((item) => item.agent === s.lead().name)).toEqual([]);
}, 30_000);

test('approving answers before the orchestrator shows a sign of life', async () => {
  const s = await boot();
  await s.approve(TWO, { before: () => (s.host.harness.slowBoot = true) });
  await expect.poll(() => s.runnersOf(s.lead().name).length, soon).toBe(1);
}, 30_000);

test('an orchestrator that fails to start after an approval is still said', async () => {
  const s = await boot();
  await s.approve(TWO, {
    before: () => (s.host.harness.startError = new Error('no harness')),
  });
  await expect.poll(() => s.lead().stop_cause ?? '', soon).toContain('failed again');
}, 30_000);

test('a harness that cannot fork starts it cold with a written brief', async () => {
  const s = await boot({ fork: false });
  await s.led();
  const [runner] = s.runnersOf(s.lead().name);
  expect(runner!.forkedFrom).toBeUndefined();
  expect(runner!.sent[0]!.text).toContain('read the plan before you decide anything');
  expect(runner!.sent[0]!.text).toMatch(/Plan: \S+\.md/);
}, 30_000);

test('a plan of one step stays with the session', async () => {
  const s = await boot();
  await s.approve(plan(step('s1', 'alpha')));
  await s.started('alpha');
  expect(s.leads()).toEqual([]);
  expect(s.owner()).toBe('session');
}, 30_000);

test('a session is woken once every step of a job it leads is finished', async () => {
  const s = await boot();
  await s.approve(plan(step('s1', 'alpha')));
  await s.started('alpha');
  await s.handIn('alpha');
  const finished = () => s.main().sent.filter((input) => /:finished[",]/.test(input.text));
  await expect.poll(() => finished().length, soon).toBe(1);
  await quiet();
  expect(finished()).toHaveLength(1);
}, 30_000);

test('a session that leads a plan is woken once for a step it is to judge', async () => {
  const s = await boot();
  await s.approve(plan(step('s1', 'alpha')));
  await s.started('alpha');
  await s.handIn('alpha');
  // The planner's own end may wake it too: only the step's event is counted.
  const woken = () => s.main().sent.filter((input) => /<rucher-wake [^>]*alpha:/.test(input.text));
  await expect.poll(() => woken().length, soon).toBe(1);
  await quiet();
  expect(woken()).toHaveLength(1);
}, 30_000);

test('two ends close together give one wake, and the session is told nothing', async () => {
  const s = await boot();
  await s.led();
  await s.started('bravo');
  // A turn of its own holds the wake back until both ends are in.
  await busy(s);
  await s.handIn('alpha');
  await s.handIn('bravo');
  const ends = () =>
    s.db(
      (open) =>
        (
          open
            .prepare("SELECT count(*) AS n FROM main_context WHERE kind = 'agent.ended'")
            .get() as {
            n: number;
          }
        ).n,
    );
  await expect.poll(ends, soon).toBeGreaterThanOrEqual(2);
  expect(s.wakes()).toEqual([]);
  await release(s);
  await expect.poll(() => s.wakes().length, soon).toBe(1);
  expect(s.wakes()[0]).toContain('agent alpha');
  expect(s.wakes()[0]).toContain('agent bravo');
  await quiet();
  expect(s.wakes()).toHaveLength(1);
  await s.say('what now');
  const read = s
    .main()
    .sent.map((input) => input.text)
    .join('\n');
  expect(read).not.toMatch(/agent (alpha|bravo)/);
  // Its turns are counted.
  expect(
    s.db(
      (open) =>
        (
          open.prepare("SELECT count(*) AS n FROM events WHERE type = 'lead_turn'").get() as {
            n: number;
          }
        ).n,
    ),
  ).toBeGreaterThan(0);
}, 30_000);

// A turn that stays open until its permission is answered.
async function busy(s: Awaited<ReturnType<typeof boot>>): Promise<FakeRunner> {
  await s.say('ask hold on', s.lead().name);
  await expect
    .poll(() => s.runnersOf(s.lead().name).at(-1)!.sent.at(-1)!.text, soon)
    .toContain('hold on');
  return s.runnersOf(s.lead().name).at(-1)!;
}

const release = (s: Awaited<ReturnType<typeof boot>>) =>
  s
    .client()
    .request('pending.list', { session: s.id })
    .then(async ({ items }) => {
      const item = items.find((entry) => entry.type === 'permission')!;
      await s.reply(item.id, item.options[0]!.id);
    });

test('an end during its turn waits for the end of the turn', async () => {
  const s = await boot();
  await s.led();
  await busy(s);
  await s.handIn('alpha');
  await quiet();
  expect(s.wakes()).toEqual([]);
  await release(s);
  await expect.poll(() => s.wakes().length, soon).toBe(1);
  expect(s.wakes()[0]).toContain('agent alpha');
}, 30_000);

test('a call outside its job is refused', async () => {
  const s = await boot();
  await s.led();
  await s.client().request('agent.create', {
    session: s.id,
    name: 'apart',
    task: 'Look apart',
    kind: 'research',
    mode: 'cold',
    mission: 'Look',
  });
  await s.started('apart');
  const refused = async (tool: string, args: object, words: RegExp) =>
    expect(await s.call(tool, args)).toMatch(words);
  await refused('agent_modify', { name: 'apart', text: 'x' }, /agent apart is not of it/);
  await refused('agent_report', { name: 'ttl-none' }, /ttl-none/);
  await refused('session_new', { name: 'other' }, /session_new is the session’s/);
  await refused('session_list', {}, /is the session’s/);
  await refused('job_rename', { job: 999, title: 'x' }, /job 999 is not of it/);
  await refused('agent_update', { name: s.lead().name, status: 'answer' }, /never waits/);
  await refused('agent_done', { name: s.lead().name, report_path: '/x' }, /is the session’s/);
  const listed = await s.call('agent_list', {});
  expect(listed).toContain('alpha');
  expect(listed).not.toContain('apart');
  expect(await s.call('agent_report', { name: 'alpha' })).toContain('alpha');
}, 45_000);

test('what it passes up is marked, and the answer wakes it', async () => {
  const s = await boot();
  await s.led(KEPT);
  await s.handIn('alpha');
  await expect.poll(() => s.wakes().length, soon).toBe(1);
  await expect.poll(() => s.runnersOf(s.lead().name).at(-1)!.closed, soon).toBe(true);
  expect(await s.call('agent_update', { name: 'alpha', pass_up: 'your call' })).toContain(
    '1 item passed up',
  );
  const item = (await s.pending()).find((entry) => entry.agent === 'alpha')!;
  expect(item.passedUp).toMatchObject({ by: 'orchestrator', why: 'your call' });
  const close = item.options.find((option) => option.role === 'close')!;
  await s.reply(item.id, close.id);
  await expect.poll(() => s.wakes().length, soon).toBe(2);
  expect(s.wakes()[1]).toContain('the human answered what was passed up');
}, 45_000);

test('the session settles what was passed up with its own tools, and it is woken', async () => {
  const s = await boot();
  await s.led(KEPT);
  await s.handIn('alpha');
  await expect.poll(() => s.wakes().length, soon).toBe(1);
  await expect.poll(() => s.runnersOf(s.lead().name).at(-1)!.closed, soon).toBe(true);
  await s.call('agent_update', { name: 'alpha', pass_up: 'your call' });
  await s.say('call agent_drop {"name":"alpha"}');
  await expect.poll(() => s.wakes().length, soon).toBe(2);
  expect(s.wakes()[1]).toContain('was passed up');
}, 45_000);

test('a restart of the server starts it again with what it missed, once', async () => {
  const s = await boot();
  await s.led();
  await busy(s);
  await s.handIn('alpha');
  await s.restart();
  await expect.poll(() => s.wakes().length, soon).toBe(1);
  expect(s.wakes()[0]).toContain('agent alpha');
  expect(s.wakes()[0]).not.toContain('failed');
  await quiet();
  await s.restart();
  await quiet();
  expect(s.wakes()).toHaveLength(1);
  expect(s.leads()).toHaveLength(1);
}, 45_000);

test('a process that dies is restarted once, then the job says nobody leads it', async () => {
  const s = await boot();
  await s.led();
  await s.handIn('alpha');
  await expect.poll(() => s.wakes().length, soon).toBe(1);
  await expect.poll(() => s.runnersOf(s.lead().name).at(-1)!.closed, soon).toBe(true);
  const die = async () => {
    const runner = await busy(s);
    (runner as unknown as { output: { close(): void } }).output.close();
  };
  await die();
  await quiet();
  expect(s.lead().stop_cause).toBeNull();
  await die();
  await expect.poll(() => s.lead().stop_cause, soon).toContain('failed again');
  const item = (await s.pending()).find((entry) => entry.id.startsWith('lead:'))!;
  expect(item.title).toBe('Nobody leads this job');
}, 45_000);

test('stopped by hand it stays stopped until resumed, and leaves the agents alone', async () => {
  const s = await boot();
  await s.led();
  const name = s.lead().name;
  await s.client().request('chat.interrupt', { session: s.id, target: { to: 'agent', name } });
  await s.handIn('alpha');
  await quiet();
  expect(s.wakes()).toEqual([]);
  expect(s.agent('bravo')).toMatchObject({ status: 'running', stop_cause: null });
  await s.restart();
  await quiet();
  expect(s.lead().stop_cause).toBe('stopped by hand');
  expect((await s.pending()).some((entry) => entry.id.startsWith('lead:'))).toBe(true);
  await s.client().request('agent.resume', { session: s.id, agents: [name] });
  await expect.poll(() => s.wakes().length, soon).toBe(1);
  expect(s.wakes()[0]).toContain('agent alpha');
}, 45_000);

test('the human gives the job to a new orchestrator, or to the session', async () => {
  const s = await boot();
  await s.led();
  const stop = () =>
    s.client().request('chat.interrupt', {
      session: s.id,
      target: { to: 'agent', name: s.lead().name },
    });
  const item = async () => (await s.pending()).find((entry) => entry.id.startsWith('lead:'))!;
  await stop();
  await s.reply((await item()).id, 'lead:new');
  await expect.poll(() => s.leads().length).toBe(2);
  await expect.poll(() => s.runnersOf(s.lead().name)[0]?.closed, soon).toBe(true);
  expect(s.owner()).toBe('orchestrator');
  await stop();
  await s.reply((await item()).id, 'lead:session');
  await expect.poll(() => s.owner()).toBe('session');
  await s.handIn('alpha');
  await s.say('what now');
  expect(
    s
      .main()
      .sent.map((input) => input.text)
      .join('\n'),
  ).toContain('agent alpha');
}, 45_000);

test('an agent stopped short wakes it, and the words it claims are kept', async () => {
  const s = await boot();
  await s.led();
  await s.say('ask hold on', 'alpha');
  await expect.poll(() => s.sent('alpha').at(-1), soon).toContain('hold on');
  await s.client().request('chat.interrupt', {
    session: s.id,
    target: { to: 'agent', name: 'alpha' },
  });
  await expect.poll(() => s.wakes().length, soon).toBe(1);
  expect(s.wakes()[0]).toContain('was stopped before it handed in');
  await expect.poll(() => s.runnersOf(s.lead().name).at(-1)!.closed, soon).toBe(true);
  await s.call('agent_apply', { agents: ['alpha'], words: 'put it in' });
  expect(
    s.db((open) =>
      open
        .prepare(
          "SELECT agent, authorised_by, authorised_words FROM events WHERE type = 'gesture' AND authorised_words IS NOT NULL",
        )
        .all(),
    ),
  ).toEqual([{ agent: 'alpha', authorised_by: 'orchestrator', authorised_words: 'put it in' }]);
}, 45_000);

type Booted = Awaited<ReturnType<typeof boot>>;

const stopIt = (s: Booted) =>
  s.client().request('chat.interrupt', {
    session: s.id,
    target: { to: 'agent', name: s.lead().name },
  });

const resumeIt = (s: Booted) =>
  s.client().request('agent.resume', { session: s.id, agents: [s.lead().name] });

const read = (s: Booted) =>
  s
    .main()
    .sent.map((input) => input.text)
    .join('\n');

// Both agents in a turn that stays open, the orchestrator at rest.
async function atWork(s: Booted) {
  await s.led();
  await s.started('bravo');
  for (const name of ['alpha', 'bravo']) {
    await s.say('ask hold on', name);
    await expect.poll(() => s.sent(name).at(-1), soon).toContain('hold on');
  }
}

async function stoppedWithoutAWake(s: Booted) {
  await expect.poll(() => s.lead().stop_cause, soon).toBe('stopped by hand');
  await quiet();
  expect(s.wakes()).toEqual([]);
  expect(s.lead().stop_cause).toBe('stopped by hand');
}

test('a stop after a resume leaves the line of the resume as it was', async () => {
  const s = await boot();
  await s.led();
  await stopIt(s);
  await resumeIt(s);
  await stopIt(s);
  const { actions } = await s.client().request('chat.history', { session: s.id });
  expect(actions!.slice(-3).map(({ text, failed }) => [text, failed])).toEqual([
    ['You stopped', undefined],
    ['You resumed', undefined],
    ['You stopped', undefined],
  ]);
}, 45_000);

test('stopping everything stops the orchestrator at rest, and wakes nobody', async () => {
  const s = await boot();
  await atWork(s);
  await s.client().request('chat.interrupt', { session: s.id, target: { to: 'all' } });
  await stoppedWithoutAWake(s);
}, 45_000);

test('the session stopping the job stops the orchestrator too', async () => {
  const s = await boot();
  await atWork(s);
  await s.say(`call agent_interrupt ${JSON.stringify({ job: s.lead().job })}`);
  await stoppedWithoutAWake(s);
}, 45_000);

test('what it stops itself is not told back to it', async () => {
  const s = await boot();
  await atWork(s);
  expect(await s.call('agent_interrupt', { name: 'alpha' })).toContain('alpha');
  const line = {
    text: 'Orchestrator stopped',
    agents: [{ name: 'alpha', known: true }],
    lead: s.lead().name,
    calls: [expect.any(String)],
  };
  for (const agent of [undefined, s.lead().name]) {
    const read = await s.client().request('chat.history', {
      session: s.id,
      ...(agent ? { agent } : {}),
    });
    expect(read.actions?.at(-1)).toMatchObject(line);
  }
  await quiet();
  expect(s.wakes()).toEqual([]);
}, 45_000);

test('what it read in a turn that never ended goes back to the session with the job', async () => {
  const s = await boot();
  await s.led();
  await expect.poll(() => s.runnersOf(s.lead().name).at(-1)!.closed, soon).toBe(true);
  s.host.harness.holdAgents = true;
  const before = s.runnersOf(s.lead().name).length;
  const path = s.host.write('alpha', 'Done.\n');
  await s.say('hold on');
  await s.client().request('chat.send', {
    session: s.id,
    target: { to: 'agent', name: 'bravo' },
    text: `call agent_done ${JSON.stringify({ name: 'bravo', report_path: path })}`,
  });
  await expect.poll(() => s.runnersOf(s.lead().name).length, soon).toBeGreaterThan(before);
  s.host.harness.holdAgents = false;
  const runner = s.runnersOf(s.lead().name).at(-1)!;
  await expect.poll(() => runner.unread.length, soon).toBe(1);
  await runner.read('mid-turn');
  await quiet();
  await s.client().request('agent.close', { session: s.id, agent: s.lead().name });
  await expect.poll(() => s.owner()).toBe('session');
  await s.say('what now');
  expect(read(s)).toContain('agent bravo');
}, 45_000);

test('stopped before its first turn, resumed, stopped and resumed again, it starts', async () => {
  const s = await boot();
  await s.approve(TWO, { before: () => s.say('ask busy') });
  await expect.poll(() => s.leads().length, soon).toBe(1);
  for (let round = 0; round < 2; round++) {
    await stopIt(s);
    await resumeIt(s);
  }
  const permission = (await s.pending()).find((entry) => entry.type === 'permission')!;
  await s.reply(permission.id, permission.options[0]!.id);
  await s.started(s.lead().name);
}, 45_000);

test('a wake waiting for its process to close does not lift a stop', async () => {
  // The held close must outlast what the test does meanwhile.
  const s = await boot({ closeTimeoutMs: 10_000 });
  await s.led();
  const runner = await busy(s);
  let open = () => {};
  runner.closeGate = new Promise<void>((resolve) => (open = resolve));
  await release(s);
  await expect.poll(() => runner.closed, soon).toBe(true);
  await s.handIn('alpha');
  await quiet();
  const stopped = stopIt(s);
  await expect.poll(() => s.lead().stop_cause, soon).toBe('stopped by hand');
  open();
  await stopped;
  await quiet();
  expect(s.lead().stop_cause).toBe('stopped by hand');
  expect(s.wakes()).toEqual([]);
}, 45_000);

for (const way of ['resume', 'job.resume', 'lead:new'] as const) {
  test(`brought back by ${way} after a restart, it is told which agents are down`, async () => {
    const s = await boot({ resumeCut: false });
    await atWork(s);
    await stopIt(s);
    await s.restart();
    await quiet();
    if (way === 'resume') await resumeIt(s);
    else if (way === 'job.resume') {
      await s.client().request('job.resume', { session: s.id, job: s.lead().job });
    } else {
      const item = (await s.pending()).find((entry) => entry.id.startsWith('lead:'))!;
      await s.reply(item.id, 'lead:new');
    }
    await expect.poll(() => s.wakes().join('\n'), soon).toContain('agent alpha');
    expect(s.wakes().join('\n')).toContain('agent bravo');
  }, 45_000);
}

test('agents the server resumes are not told as down, and a stopped orchestrator stays so', async () => {
  const s = await boot();
  await atWork(s);
  await stopIt(s);
  await s.restart();
  for (const name of ['alpha', 'bravo']) {
    await expect.poll(() => s.agent(name).stop_cause, soon).toBeNull();
  }
  await stoppedWithoutAWake(s);
  await resumeIt(s);
  await quiet();
  expect(s.wakes().join('\n')).not.toContain('failed');
}, 45_000);

test('a closed session starts no orchestrator until it is opened', async () => {
  const s = await boot();
  await s.approve(TWO, {
    before: () => s.client().request('session.close', { session: s.id }),
  });
  await quiet();
  expect(s.leads()).toHaveLength(1);
  expect(s.runnersOf(s.lead().name)).toEqual([]);
  await s.client().request('session.resume', { session: s.id });
  await s.started(s.lead().name);
}, 45_000);

test('resuming it in a closed session opens the session', async () => {
  const s = await boot();
  await s.led();
  await s.handIn('alpha');
  await expect.poll(() => s.wakes().length, soon).toBe(1);
  await stopIt(s);
  await s.client().request('session.close', { session: s.id });
  const runners = s.runnersOf(s.lead().name).length;
  await s.handIn('bravo').catch(() => {});
  await resumeIt(s);
  await expect.poll(() => s.runnersOf(s.lead().name).length, soon).toBeGreaterThan(runners);
}, 45_000);

test('a step started again by hand wakes it about what it passed up', async () => {
  const s = await boot();
  await s.led();
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await expect.poll(() => s.wakes().length, soon).toBe(1);
  await expect.poll(() => s.runnersOf(s.lead().name).at(-1)!.closed, soon).toBe(true);
  await s.call('agent_update', { name: s.lead().name, pass_up: 'your call' });
  await s
    .client()
    .request('job.step', { session: s.id, job: s.lead().job, step: 's1', action: 'start' });
  await expect.poll(() => s.wakes().join('\n'), soon).toContain('the human answered');
}, 45_000);

test('no new plan brings an orchestrator back to a job led from the session', async () => {
  const s = await boot();
  await s.led();
  await stopIt(s);
  const item = (await s.pending()).find((entry) => entry.id.startsWith('lead:'))!;
  await s.reply(item.id, 'lead:session');
  await expect.poll(() => s.owner()).toBe('session');
  const job = s.leads()[0]!.job;
  await s.approve(plan(step('s3', 'charlie'), step('s4', 'delta')), { name: 'more', job });
  await s.started('charlie');
  expect(s.leads()).toHaveLength(1);
  expect(s.owner()).toBe('session');
}, 45_000);

test('orchestrators start two at a time', async () => {
  const s = await boot({ resumeCut: false });
  const names = [
    ['ttl', 'alpha', 'bravo'],
    ['csv', 'charlie', 'delta'],
    ['pdf', 'echo', 'golf'],
  ];
  for (const [name, first, second] of names) {
    await s.approve(plan(step('s1', first!), step('s2', second!)), { name: name! });
    await s.started(first!);
    await s.started(second!);
    await expect.poll(() => s.runnersOf(s.lead().name)[0]?.closed, soon).toBe(true);
  }
  const all = () =>
    s.host.harness.runners.filter((runner) =>
      s.leads().some((lead) => lead.id === runner.opts.agent?.id),
    );
  const before = all().length;
  s.host.harness.slowBoot = true;
  await s.restart();
  await expect.poll(() => all().length - before, soon).toBe(2);
  await quiet();
  expect(all().length - before).toBe(2);
  await all()[before]!.boot();
  await expect.poll(() => all().length - before, soon).toBe(3);
}, 60_000);

const brief = { goal: 'g', why: 'w', done: 'd' };
const research = (id: string, title: string, more: object = {}) => ({
  id,
  title,
  kind: 'research',
  brief,
  ...more,
});
const review = (id: string, title: string, of: string) =>
  research(id, title, { kind: 'review', target: of, loop: { back: of, rounds: 2 } });

test('a job of five steps and two loops tells the session its steps and end, in no turn', async () => {
  const s = await boot();
  const args = {
    title: 'Export CSV',
    words: 'do these, reviewed',
    steps: [
      research('s1', 'alpha'),
      review('r1', 'check alpha', 's1'),
      research('s2', 'bravo'),
      review('r2', 'check bravo', 's2'),
      research('s3', 'charlie', { deps: ['r1', 'r2'] }),
    ],
  };
  const events: string[] = [];
  s.client().on('job.event', (event) => events.push(event.text));
  const start = `call job_start ${JSON.stringify(args)}`;
  await s.say(start);
  await expect.poll(() => s.leads().length, soon).toBe(1);
  // The same call again, as after a time out.
  await s.say(start);
  await expect.poll(() => s.main().sent.length, soon).toBe(2);
  await quiet();
  expect(s.leads()).toHaveLength(1);
  expect(s.owner()).toBe('orchestrator');
  expect(s.db((open) => open.prepare('SELECT count(*) AS n FROM jobs').get())).toEqual({ n: 1 });
  const { workspaces } = await s.client().request('state.snapshot', {});
  const [job] = workspaces.flatMap(({ sessions }) => sessions.flatMap(({ jobs }) => jobs));
  expect(job!.progress).toEqual({ text: '0 of 5 steps', graph: true });
  const { title, steps } = await s.client().request('job.show', { session: s.id, job: job!.id });
  expect(title).toBe('Export CSV');
  expect(steps.map(({ step, live }) => [step.id, live?.tone])).toEqual([
    ['s1', 'working'],
    ['r1', 'next'],
    ['s2', 'working'],
    ['r2', 'next'],
    ['s3', 'next'],
  ]);
  expect(steps[1]).toMatchObject({ abbr: 'rv', rounds: 2, after: ['s1'] });

  const named = (step: string) =>
    s.db(
      (open) =>
        open
          .prepare(
            'SELECT name FROM agents JOIN job_steps ON agent_id = agents.id WHERE job_steps.id = ?',
          )
          .get(step) as { name: string } | undefined,
    )?.name;
  const run = async (step: string) => {
    await expect.poll(() => named(step), soon).toBeDefined();
    const name = named(step)!;
    await s.started(name);
    await s.handIn(name);
    return name;
  };
  const close = (name: string) => s.client().request('agent.close', { session: s.id, agent: name });
  for (const [work, check] of [
    ['s1', 'r1'],
    ['s2', 'r2'],
  ] as const) {
    const worker = await run(work);
    const reviewer = await run(check);
    await close(reviewer);
    await close(worker);
  }
  await close(await run('s3'));
  await quiet();

  const turns = s.main().sent.length;
  expect(turns).toBe(2);
  await s.say('what now');
  const read = s.main().sent.at(-1)!.text;
  expect(read.slice(0, read.indexOf('</rucher-context>')).split('\n')).toEqual([
    '<rucher-context>',
    'job 1 "Export CSV" · s1+r1 "alpha" done',
    'job 1 "Export CSV" · s2+r2 "bravo" done',
    'job 1 "Export CSV" · s3 "charlie" done',
    'job 1 "Export CSV" ended · 5 of 5 steps done · nothing open',
    '',
  ]);
  expect(s.main().sent).toHaveLength(3);
  expect(events).toContain('alpha ended · review');
  expect(events.filter((text) => text.startsWith('step s1 started · '))).toHaveLength(1);

  const block = async () => (await jobLine(s))!.block!;
  const kept = await block();
  expect(kept.head).toMatch(/ · ended · 5 of 5 steps$/);
  expect(kept.groups.map((group) => group.title)).toContain('s1 · alpha');
  const listed = kept.groups.flatMap((group) => group.lines.map((line) => line.text));
  expect(listed.toSorted()).toEqual(events.toSorted());
  // The same in a second window and after a restart.
  await s.restart();
  expect(await block()).toEqual(kept);
}, 60_000);

const jobLine = async (s: Booted) =>
  (await s.client().request('chat.history', { session: s.id })).jobs?.find((line) => line.block);

test('an orchestrator’s answer to the user is one line of its block, told live', async () => {
  const s = await boot();
  await s.led();
  const name = s.lead().name;
  const heads: string[] = [];
  await s.client().request('state.subscribe', {});
  s.client().on('job.changed', ({ line }) => line.block && heads.push(line.block.head));
  const leader = async () =>
    (await s.client().request('state.snapshot', {})).workspaces
      .flatMap((workspace) => workspace.sessions)
      .find((session) => session.id === s.id)!.jobs[0]!;
  const listed = await leader();
  expect(listed.agents[0]).toBe(name);
  expect(listed.leader).toMatchObject({ name });
  await s.say('where are you?', name);
  await expect.poll(() => heads.at(-1), soon).toContain(`${name} answered: echo: where are you?`);
  expect(heads.at(-1)).toContain('0 of 2 steps');
  await s.client().request('chat.interrupt', { session: s.id, target: { to: 'agent', name } });
  await expect
    .poll(async () => (await leader()).leader, soon)
    .toEqual({
      name,
      state: 'stopped',
      resume: true,
    });
}, 45_000);

const QUESTION = { text: 'Which store?', recommendation: 'redis' };

// A research hands in no question.
const asking = (...steps: string[]) => plan(...steps).replaceAll('kind: research', 'kind: free');

const held = async (s: Booted) =>
  (await s.pending()).find((item) => item.id.startsWith('gesture:'));

test('a question its turn left open becomes the user’s, while the other step goes on', async () => {
  const s = await boot();
  await s.led(asking(step('s1', 'alpha'), step('s2', 'bravo')));
  await s.started('bravo');
  await s.handIn('alpha', { questions: [QUESTION] });
  await expect
    .poll(async () => (await s.pending()).find((item) => item.agent === 'alpha')?.expected, soon)
    .toEqual({ who: 'human', why: 'the orchestrator did not decide' });
  const item = (await s.pending()).find((entry) => entry.agent === 'alpha')!;
  expect(item.job).not.toBeNull();
  expect(item.passedUp).toMatchObject({ by: 'orchestrator' });
  expect(s.agent('bravo').status).toBe('running');
}, 45_000);

// Within whatever turn is under way.
async function callAs(runner: FakeRunner, name: string, args: Record<string, unknown>) {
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
}

test('a report its own answer left open is the user’s at the end of the same turn', async () => {
  const s = await boot();
  await s.led(KEPT.replaceAll('kind: research', 'kind: free'));
  await s.started('bravo');
  s.host.harness.holdAgents = true;
  await s.handIn('alpha', { questions: [QUESTION] });
  await expect.poll(() => s.wakes().length, soon).toBe(1);
  const lead = s.runnersOf(s.lead().name).at(-1)!;
  await lead.read('mid-turn');
  await quiet();
  const view = async () => {
    const { workspaces } = await s.client().request('state.snapshot', {});
    const found = workspaces.flatMap((one) => one.sessions).find((one) => one.id === s.id)!;
    const agent = found.agents.find((one) => one.name === 'alpha')!;
    const waits = found.waiting.some((one) => one.name === 'alpha');
    return { waits, expected: agent.expected, action: agent.actionText };
  };
  expect(await view()).toEqual({
    waits: false,
    expected: 'orchestrator',
    action: '→ orchestrator',
  });
  const answers = [{ n: 1, answer: QUESTION.recommendation }];
  await callAs(lead, 'agent_answer', { name: 'alpha', answers });
  const item = async () => (await s.pending()).find((entry) => entry.agent === 'alpha');
  expect((await item())!.type).not.toBe('question');
  lead.holding = false;
  lead.report({ type: 'turn-end', reason: 'done' });
  await expect
    .poll(async () => (await item())?.expected, soon)
    .toEqual({ who: 'human', why: 'the orchestrator did not decide' });
  expect(await view()).toMatchObject({ waits: true, expected: undefined });
}, 45_000);

test('an orchestrator answers its steps, never a planner beside them', async () => {
  const s = await boot();
  await s.led(asking(step('s1', 'alpha'), step('s2', 'bravo')));
  await s.client().request('agent.create', {
    session: s.id,
    name: 'next',
    task: 't',
    kind: 'plan',
    mode: 'cold',
    mission: 'Plan more',
    job: s.agent('alpha').job,
  });
  await s.started('next');
  await s.handIn('next', { questions: [QUESTION] }, TWO);
  s.host.harness.holdAgents = true;
  await s.handIn('alpha', { questions: [QUESTION] });
  await expect.poll(() => s.wakes().length, soon).toBeGreaterThan(0);
  const lead = s.runnersOf(s.lead().name).at(-1)!;
  await lead.read('mid-turn');
  const expected = async (name: string) =>
    (await s.pending()).find((item) => item.agent === name)?.expected;
  expect(await expected('next')).toEqual({
    who: 'human',
    why: 'no approved step covers the question',
  });
  const answers = [{ n: 1, answer: 'memory' }];
  const next = { name: 'next', answers };
  expect(await callAs(lead, 'agent_answer', next)).toContain('Waiting on the user');
  const alpha = await callAs(lead, 'agent_answer', { name: 'alpha', answers });
  expect(alpha).not.toContain('Waiting on');
  const given = () =>
    s.db((open) =>
      open
        .prepare(
          `SELECT name, answered_by AS by FROM agent_questions
           JOIN agents ON agents.id = agent_id ORDER BY name`,
        )
        .all(),
    );
  expect(given()).toEqual([
    { name: 'alpha', by: 'orchestrator' },
    { name: 'next', by: null },
  ]);
  lead.holding = false;
  s.host.harness.holdAgents = false;
  lead.report({ type: 'turn-end', reason: 'done' });
  await quiet();
  // What the user tells it in its own thread is theirs.
  await s.call('agent_answer', next);
  expect(given()[1]).toEqual({ name: 'next', by: 'relayed-orchestrator' });
}, 45_000);

test('a gesture the orchestrator may not make waits, survives a restart and runs on a yes', async () => {
  const s = await boot();
  await s.led(KEPT);
  await s.handIn('alpha');
  const said = await s.call('agent_drop', { name: 'alpha', reason: 'not needed' });
  expect(said).toContain('Waiting on the user, not done: close alpha');
  expect(s.agent('alpha').status).not.toBe('closed');
  const item = (await held(s))!;
  expect(item).toMatchObject({
    what: 'close alpha',
    title: 'Waiting to close alpha',
    options: [{ label: 'Run: close alpha' }, { label: "Don't" }],
    expected: { who: 'human' },
    passedUp: { by: 'orchestrator', why: 'autonomy.gestures.launch is human' },
  });
  expect(item.text).toContain('step s1');
  await s.restart();
  expect((await held(s))?.id).toBe(item.id);
  await s.reply(item.id, 'gesture:run');
  await expect.poll(() => s.agent('alpha').status, soon).toBe('closed');
  await expect.poll(() => s.wakes().join('\n'), soon).toContain('The user agreed to close alpha');
  expect(await held(s)).toBeUndefined();
  const journal = s.db(
    (open) =>
      open.prepare("SELECT authorised_by FROM events WHERE type = 'gesture'").all() as {
        authorised_by: string | null;
      }[],
  );
  expect(journal.map((line) => line.authorised_by)).toContain('human');
}, 60_000);

for (const restarted of [false, true]) {
  const when = restarted ? ', after a restart' : '';
  test(`a refused close hands the report to the user at once, with a notice${when}`, async () => {
    const s = await boot();
    await s.led(KEPT);
    await s.handIn('alpha');
    await s.call('agent_drop', { name: 'alpha', reason: 'not needed' });
    if (restarted) await s.restart();
    const notices: string[] = [];
    s.client().on('attention', ({ agent }) => agent && notices.push(agent));
    await s.client().request('state.subscribe', {});
    const report = async () => (await s.pending()).find((entry) => entry.agent === 'alpha');
    expect(await report()).toBeUndefined();

    await s.reply((await held(s))!.id, 'gesture:refuse');

    expect(await report()).toMatchObject({
      type: 'report',
      expected: { who: 'human', why: 'the user refused it' },
      passedUp: { by: 'orchestrator' },
    });
    await expect.poll(() => notices, soon).toContain('alpha');
  }, 60_000);
}

test('a held gesture whose agent the user closed is withdrawn with a sentence', async () => {
  const s = await boot();
  await s.led(KEPT);
  await s.handIn('alpha');
  await s.call('agent_drop', { name: 'alpha' });
  expect(await held(s)).toBeDefined();
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await expect.poll(() => held(s), soon).toBeUndefined();
  await expect.poll(() => s.wakes().join('\n'), soon).toContain('was withdrawn');
}, 45_000);

test('two answers at once send the agent back once, with both', async () => {
  const s = await boot();
  await s.approve(asking(step('s1', 'alpha')));
  await s.started('alpha');
  await s.handIn('alpha', {
    questions: [QUESTION, { text: 'For how long?', recommendation: 'a day' }],
  });
  const answer = (n: number, text: string) =>
    s.client().request('questions.answer', {
      session: s.id,
      agent: 'alpha',
      answers: [{ n, answer: text }],
    });
  await Promise.all([answer(1, 'memory'), answer(2, 'a week')]);
  await expect.poll(() => s.agent('alpha').status, soon).toBe('running');
  await expect.poll(() => s.sent('alpha').join('\n'), soon).toContain('2. a week');
  expect(s.sent('alpha').join('\n')).toContain('1. memory');
}, 45_000);

test('the session learns what the user answered in a job it does not lead, in no turn', async () => {
  const s = await boot();
  await s.led(asking(step('s1', 'alpha'), step('s2', 'bravo')));
  await s.handIn('alpha', { questions: [QUESTION] });
  const turns = s.main().sent.length;
  await s.client().request('questions.answer', {
    session: s.id,
    agent: 'alpha',
    answers: [{ n: 1, answer: 'memory' }],
  });
  await expect.poll(() => s.wakes().join('\n'), soon).toContain('1. memory');
  await quiet();
  expect(s.main().sent).toHaveLength(turns);
  await s.say('go on');
  const read = s.main().sent.at(-1)!.text;
  expect(read).toContain('agent alpha 1 question answered by the human');
  expect(read).toContain('1. memory · told to the orchestrator of job');
}, 45_000);

const building = (id: string, title: string) => research(id, title, { kind: 'implement' });

async function handInChange(s: Booted, name: string) {
  await s.started(name);
  const { isolated_space } = s.db(
    (open) =>
      open.prepare('SELECT isolated_space FROM agents WHERE name = ?').get(name) as {
        isolated_space: string;
      },
  );
  writeFileSync(join(isolated_space, `${name}.txt`), 'x\n');
  await s.handIn(name);
  return isolated_space;
}

const applyItem = async (s: Booted, name: string) =>
  (await s.pending()).find((item) => item.agent === name)?.expected;

test('an apply of a job holding the user’s words wakes its owner to judge it', async () => {
  const s = await boot();
  const args = {
    title: 'Export CSV',
    words: 'apply and commit at the end',
    steps: [building('s1', 'alpha'), research('s2', 'bravo')],
  };
  await s.say(`call job_start ${JSON.stringify(args)}`);
  await expect.poll(() => s.leads().length, soon).toBe(1);
  await s.started(s.lead().name);
  expect(s.sent(s.lead().name)[0]).toContain('apply and commit at the end');
  await handInChange(s, 'alpha');
  await expect.poll(() => s.wakes().join('\n'), soon).toContain('agent alpha');
  await expect
    .poll(() => applyItem(s, 'alpha'), soon)
    .toEqual({ who: 'human', why: 'the orchestrator did not decide' });
}, 45_000);

const allowApply = async (s: Booted) => {
  const words = 'Apply until this job is finished';
  await s.say(`${words}.`);
  await s.say(`call job_allow ${JSON.stringify({ job: 1, acts: ['apply'], words })}`);
  await expect
    .poll(() => s.db((open) => open.prepare('SELECT id FROM permissions').all().length), soon)
    .toBe(1);
};

async function startReviewed(s: Booted) {
  const args = {
    title: 'Export CSV',
    words: 'apply and commit at the end',
    steps: [building('s1', 'alpha'), review('r1', 'check alpha', 's1'), research('s2', 'bravo')],
  };
  await s.say(`call job_start ${JSON.stringify(args)}`);
  await expect.poll(() => s.leads().length, soon).toBe(1);
  await s.started(s.lead().name);
}

async function reviewedAfterAFix(s: Booted, before?: () => Promise<void>) {
  await startReviewed(s);
  await before?.();
  await handInChange(s, 'alpha');
  await s.started('check-alpha');
  await s.handIn('check-alpha', { findings: [{ severity: 'to_fix', text: 'more' }] });
  await s.call('review_decide', { name: 'check-alpha', decisions: [{ n: 1, decision: 'sent' }] });
  await expect.poll(() => s.agent('alpha').status, soon).toBe('running');
  // A turn held open, so the reviewer is back at work before the rework is read.
  await quiet();
  await s.say('open', s.lead().name);
  await expect.poll(() => s.sent(s.lead().name).at(-1), soon).toContain('open');
  await s.handIn('alpha');
  await s.say(
    `call agent_modify ${JSON.stringify({ name: 'check-alpha', text: 'check' })}`,
    s.lead().name,
  );
  await expect.poll(() => s.agent('check-alpha').status, soon).toBe('running');
  await quiet();
  await s.handIn('check-alpha');
}

test('an apply that a passing review frees goes to the user with that turn', async () => {
  const s = await boot();
  await reviewedAfterAFix(s);
  await expect
    .poll(() => applyItem(s, 'alpha'), soon)
    .toEqual({ who: 'human', why: 'the orchestrator did not decide' });
}, 45_000);

test('under a permission to apply, the orchestrator keeps what a passing review frees', async () => {
  const s = await boot();
  await reviewedAfterAFix(s, () => allowApply(s));
  await quiet();
  expect((await applyItem(s, 'alpha'))?.who).toBe('owner');
}, 45_000);

test('a finding ignored in a later turn frees the apply to the user', async () => {
  const s = await boot();
  await startReviewed(s);
  await handInChange(s, 'alpha');
  await s.started('check-alpha');
  await s.handIn('check-alpha', { findings: [{ severity: 'to_fix', text: 'more' }] });
  await quiet();
  await s.call('review_decide', {
    name: 'check-alpha',
    decisions: [{ n: 1, decision: 'ignored', reason: 'no' }],
  });
  await expect
    .poll(() => applyItem(s, 'alpha'), soon)
    .toEqual({ who: 'human', why: 'the orchestrator did not decide' });
}, 45_000);

// An apply the orchestrator was not told of yet, in a turn that then passes up its own.
async function passUpOwn(s: Booted, before?: () => Promise<void>) {
  await s.say(
    `call job_start ${JSON.stringify({
      title: 'Export CSV',
      words: 'apply and commit at the end',
      steps: [building('s1', 'alpha'), research('s2', 'bravo')],
    })}`,
  );
  await expect.poll(() => s.leads().length, soon).toBe(1);
  await s.started(s.lead().name);
  await before?.();
  await quiet();
  const { name } = s.lead();
  await s.say('open', name);
  await expect.poll(() => s.sent(name).at(-1), soon).toContain('open');
  await handInChange(s, 'alpha');
  await s.say(`call agent_update ${JSON.stringify({ name, pass_up: 'your call' })}`, name);
}

test('pass_up under the orchestrator’s own name takes the applies of its job', async () => {
  const s = await boot();
  await passUpOwn(s);
  await expect.poll(() => applyItem(s, 'alpha'), soon).toEqual({ who: 'human', why: 'your call' });
}, 45_000);

test('under a permission to apply, pass_up under its own name leaves the applies', async () => {
  const s = await boot();
  await passUpOwn(s, () => allowApply(s));
  // Its hand-in is read in the next turn, which leaves it.
  await expect
    .poll(() => applyItem(s, 'alpha'), soon)
    .toEqual({ who: 'human', why: 'the orchestrator did not decide' });
}, 45_000);

test('a session that leads loses to the user the apply its review frees', async () => {
  const s = await boot();
  const args = {
    title: 'Export CSV',
    words: 'apply and commit at the end',
    steps: [building('s1', 'alpha')],
  };
  await s.say(`call job_start ${JSON.stringify(args)}`);
  await s.started('alpha');
  expect(s.leads()).toEqual([]);
  await quiet();
  // The review is launched in the turn where alpha hands in.
  await s.say('open');
  await expect.poll(() => s.main().sent.at(-1)!.text, soon).toContain('open');
  await handInChange(s, 'alpha');
  const launch = {
    name: 'check',
    task: 't',
    kind: 'review',
    target: 'alpha',
    mode: 'cold',
    mission: 'Check it.',
    job: 1,
  };
  await s.main().send({ text: `call agent_create ${JSON.stringify(launch)}` });
  await expect.poll(() => s.agent('check')?.status, soon).toBe('running');
  await s.started('check');
  await quiet();
  await s.handIn('check');
  await expect
    .poll(() => applyItem(s, 'alpha'), soon)
    .toEqual({ who: 'human', why: 'the session did not decide' });
}, 45_000);

test('without them an apply goes straight to the user and wakes nobody', async () => {
  const s = await boot();
  await s.led(plan(step('s1', 'alpha'), step('s2', 'bravo')).replace('research', 'implement'));
  await handInChange(s, 'alpha');
  await expect
    .poll(() => applyItem(s, 'alpha'), soon)
    .toEqual({ who: 'human', why: "to apply needs the user's words" });
  await quiet();
  expect(s.wakes()).toEqual([]);
}, 45_000);

const words = (s: Booted) =>
  s.db((open) =>
    (open.prepare('SELECT handover FROM jobs ORDER BY id').all() as { handover: string | null }[])
      .map((row) => row.handover)
      .map((handover) => handover && (JSON.parse(handover) as object)),
  );
const TYPED = 'export CSV, apply and commit at the end';
const BUILD = plan(step('s1', 'alpha'), step('s2', 'bravo')).replace('research', 'implement');

test('what was typed to launch a plan is its job’s words, which its orchestrator gets', async () => {
  const s = await boot();
  await s.approve(BUILD, { typed: TYPED });
  await s.started('alpha');
  expect(words(s)).toEqual([{ words: TYPED, source: 'mission' }]);
  await s.started(s.lead().name);
  expect(s.sent(s.lead().name)[0]).toContain(JSON.stringify(TYPED));
  await handInChange(s, 'alpha');
  await expect.poll(() => s.wakes().join('\n'), soon).toContain('agent alpha');
}, 45_000);

test('typed words leave a job the session leads to the user', async () => {
  const s = await boot();
  await s.approve(plan(step('s1', 'alpha')).replace('research', 'implement'), { typed: TYPED });
  await handInChange(s, 'alpha');
  await expect
    .poll(() => applyItem(s, 'alpha'), soon)
    .toEqual({ who: 'human', why: "to apply needs the user's words" });
}, 45_000);

test('a mission nobody typed, and a job that was there already, keep no words', async () => {
  const s = await boot();
  const create = (name: string, extra: object) =>
    s.client().request('agent.create', {
      session: s.id,
      name,
      task: 't',
      kind: 'research',
      mode: 'cold',
      mission: TYPED,
      ...extra,
    });
  await create('look', {});
  await create('read', { job: 1, typed: TYPED });
  expect(words(s)).toEqual([null]);
}, 45_000);

test('a proposal gives no words, edited or not', async () => {
  const s = await boot();
  await s.say('hello');
  const launch = async (name: string, written: string, mission: string) => {
    await s.say(
      `call launch_propose ${JSON.stringify({ name, task: name, kind: 'research', mode: 'cold', mission: written })}`,
    );
    const read = async () =>
      (await s.client().request('state.snapshot', {})).workspaces
        .flatMap((workspace) => workspace.sessions)[0]!
        .proposals.find((one) => one.fields?.name === name);
    await expect.poll(read, soon).toBeDefined();
    const { id: proposal, version } = (await read())!;
    await s.client().request('agent.create', {
      session: s.id,
      proposal,
      proposalVersion: version!,
      mission,
      typed: mission,
    });
  };
  await launch('same', TYPED, TYPED);
  await launch('typo', 'Fix the crat, apply and commit', 'Fix the cart, apply and commit');
  await launch('stop', 'Fix it. Apply and commit.', 'Fix it Apply and commit.');
  await launch('list', 'Do not:\n- push', 'Do not:\n- push\n- apply or commit');
  await launch('held', 'Only if I say. Commit.', 'Only if I say. Commit. Only if I say.');
  expect(words(s)).toEqual([null, null, null, null, null]);
}, 45_000);

const launchTyped = async (s: Booted, name: string) => {
  await s.client().request('agent.create', {
    session: s.id,
    name,
    task: 't',
    kind: 'research',
    mode: 'cold',
    mission: TYPED,
    typed: TYPED,
  });
  await s.started(name);
};

const closedTypedJob = async (s: Booted) => {
  await launchTyped(s, 'look');
  await s.handIn('look');
  await s.client().request('agent.close', { session: s.id, agent: 'look' });
};

test('typed words go with the job that closes, and a new plan does not get them', async () => {
  const s = await boot();
  await closedTypedJob(s);
  expect(words(s)).toEqual([null]);
  await s.approve(BUILD, { job: 1 });
  await s.started(s.lead().name);
  expect(s.sent(s.lead().name)[0]).not.toContain(TYPED);
}, 45_000);

test('a follow-up a model launches reopens a job without its typed words', async () => {
  const s = await boot();
  await s.say('hello');
  await closedTypedJob(s);
  await s.say(
    `call agent_create ${JSON.stringify({ name: 'more', task: 't', kind: 'research', mode: 'cold', mission: 'Go on.', job: 1 })}`,
  );
  await s.started('more');
  expect(s.agent('more').job).toBe(1);
  expect(words(s)).toEqual([null]);
}, 45_000);

test('gestures on one agent are told apart, and one that cannot run is not asked', async () => {
  const s = await boot();
  await s.led(BUILD);
  const space = await handInChange(s, 'alpha');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: space,
      encoding: 'utf8',
    }).trim();
  git('add', '-A');
  git('commit', '-q', '-m', 'alpha');
  const commit = git('rev-parse', 'HEAD');
  await s.call('agent_step', { name: 'alpha', step: 'committed', commit });
  await s.call('agent_step', { name: 'alpha', step: 'applied' });
  const rows = async () =>
    (await s.pending())
      .filter((item) => item.id.startsWith('gesture:'))
      .map(({ what, options }) => [what, options[0]!.label]);
  expect(await rows()).toEqual([
    ['commit alpha (committed)', 'Run: commit alpha (committed)'],
    ['apply alpha (applied)', 'Run: apply alpha (applied)'],
  ]);
  for (const [args, refusal] of [
    [{ name: 'ghost', step: 'applied' }, 'No agent'],
    [{ name: 'alpha', step: 'committed' }, 'needs the commit'],
    [{ name: 'alpha', step: 'committed', commit: 'abc1234' }, 'not known to be in'],
    [{ name: 'alpha', step: 'pushed' }, ''],
  ] as const) {
    expect(await s.call('agent_step', args)).toContain(refusal);
  }
  expect(await rows()).toHaveLength(2);
}, 45_000);

test('a gesture that can only fail is refused to its caller, and asked of nobody', async () => {
  const s = await boot();
  await s.led(
    plan(
      step('s1', 'alpha'),
      step('s2', 'bravo', ', target: s1, loop: { back: s1, rounds: 2 }').replace(
        'kind: research',
        'kind: review',
      ),
    ).replace('research', 'implement'),
  );
  await handInChange(s, 'alpha');
  await s.started('bravo');
  const applied = await s.call('agent_apply', { agents: ['alpha'] });
  expect(applied).toContain('held by bravo');
  const ended = await s.call('job_done', { summary: 'x', commit: true });
  expect(ended).toContain('is not done');
  expect(await held(s)).toBeUndefined();
}, 45_000);

test('a session the server woke cannot open a job on its own: job_start waits', async () => {
  const s = await boot();
  await s.say('hello');
  await s.client().request('agent.create', {
    session: s.id,
    name: 'look',
    task: 'Look',
    kind: 'research',
    mode: 'cold',
    mission: 'Look',
  });
  await s.started('look');
  // The woken turn stays open: its wake is left unread.
  s.main().holding = true;
  await s.handIn('look');
  await expect
    .poll(() => s.main().unread.at(-1)?.text ?? '', soon)
    .toMatch(/^(<rucher-context>[\s\S]*)?<rucher-wake/);
  const { url, token } = s.main().opts.mcp;
  const mcp = new McpClient({ name: 'fake-agent', version: '0.0.0' });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  cleanups.unshift(() => mcp.close());
  const said = await mcp.callTool({
    name: 'job_start',
    arguments: {
      title: 'Export CSV',
      words: 'go on',
      steps: [research('s1', 'alpha'), research('s2', 'bravo')],
    },
  });
  expect(JSON.stringify(said.content)).toContain('Waiting on the user');
  expect(await held(s)).toMatchObject({ title: 'Waiting to launch job "Export CSV"' });
  expect(s.leads()).toEqual([]);
}, 45_000);

test('room that frees up is the orchestrator’s to give', async () => {
  // Room for one of these at a time.
  const s = await boot({ points: 2 });
  const three = [step('s1', 'alpha'), step('s2', 'bravo'), step('s3', 'charlie')];
  await s.approve(
    plan(...three.map((one) => one.replace('kind: research', 'kind: research, level: 2'))),
  );
  await s.started('alpha');
  await s.handIn('alpha');
  const questions = () =>
    s
      .sent(s.lead().name)
      .filter((text) => text.startsWith('<rucher-wake') && text.includes('"pick"'));
  await expect.poll(() => questions().length, soon).toBe(1);
  expect(questions()[0]).toContain('- bravo: 2 points');
  expect(questions()[0]).toContain('- charlie: 2 points');
  expect((await s.pending()).filter((item) => item.agent === s.lead().name)).toEqual([]);
  const answer = await s.call('agent_update', { name: s.lead().name, pick: ['charlie'] });
  expect(answer).toContain('Noted');
  await s.started('charlie');
  await quiet();
  expect(s.runnersOf('bravo')).toEqual([]);
  expect(questions()).toHaveLength(1);
}, 30_000);

test('it is not asked to choose while cut agents of its session come back', async () => {
  const s = await boot();
  await s.led();
  const store = openCarnetStore({ env: s.host.env });
  cleanups.unshift(() => store.close());
  let resuming = true;
  const sent: string[] = [];
  const leaders = new Leaders({
    store,
    isOpen: () => true,
    resuming: () => resuming,
    blocked: () => false,
    agents: {
      hasProcess: () => true,
      comingBack: () => false,
      send: (_id: number, message: { text: string }) => {
        sent.push(message.text);
        return Promise.resolve();
      },
    },
  } as unknown as ConstructorParameters<typeof Leaders>[0]);

  expect(leaders.ask(s.lead().id, 'which first?')).toBe(false);
  expect(sent).toEqual([]);
  resuming = false;
  expect(leaders.ask(s.lead().id, 'which first?')).toBe(true);
  expect(sent).toEqual(['which first?']);
}, 30_000);

const listedMoves = async (s: Booted) =>
  (await jobLine(s))?.block!.groups.flatMap((group) => group.lines.map((line) => line.text)) ?? [];

const skipStep = (s: Booted, step: string) =>
  s.client().request('job.step', { session: s.id, job: 1, step, action: 'skip' });

const THREE = plan(step('s1', 'alpha'), step('s2', 'bravo'), step('s3', 'charlie', ', deps: [s1]'));

test('a step skipped after a restart, the session not reopened, is in the block', async () => {
  const s = await boot();
  await s.led(THREE);
  await s.reboot();
  await skipStep(s, 's3');
  await expect.poll(() => listedMoves(s), soon).toContain('step s3 skipped');
}, 45_000);

test('what changed just before the server was killed is told once at the next start', async () => {
  const s = await boot();
  await s.led(THREE);
  await s.reboot(() =>
    s.db((open) => open.exec("UPDATE job_steps SET status = 'skipped' WHERE id = 's3'")),
  );
  const skips = async () =>
    (await listedMoves(s)).filter((text) => text === 'step s3 skipped').length;
  await expect.poll(skips, soon).toBe(1);
  await s.reboot();
  await quiet();
  expect(await skips()).toBe(1);
}, 45_000);

test('a job that ended before moves were kept shows its agents’ lines', async () => {
  const s = await boot();
  await s.led(THREE);
  await s.handIn('alpha');
  await s.reboot(() =>
    s.db((open) => open.exec("DELETE FROM events WHERE type IN ('job_move', 'job_seen')")),
  );
  await quiet();
  const [line] = (await s.client().request('chat.history', { session: s.id })).jobs!;
  expect(line!.block).toBeUndefined();
  expect(line!.events.length).toBeGreaterThan(0);
}, 45_000);

test('the steps a launch adds with `then` have their moves too', async () => {
  const s = await boot();
  await s.say('hello');
  await s.client().request('agent.create', {
    session: s.id,
    name: 'survey',
    task: 'Survey the cache',
    kind: 'research',
    mode: 'cold',
    mission: 'Survey the cache',
    then: [{ kind: 'verify', via: 'spawn', loop: { rounds: 2 } }],
  });
  await s.started('survey');
  await s.handIn('survey');
  await expect.poll(() => listedMoves(s), soon).not.toEqual([]);
  expect((await jobLine(s))!.block!.head).toContain('of 2 steps');
}, 45_000);

test('a wake says of each hand-in who it waits on, and the record keeps the words', async () => {
  const s = await boot();
  await s.led(asking(step('s1', 'alpha'), step('s2', 'bravo')));
  await s.started('bravo');
  await busy(s);
  await s.handIn('alpha', { blocked: { on: 'environment', cause: 'down', tried: 'ping' } });
  await s.handIn('bravo');
  await release(s);
  await expect.poll(() => s.wakes().join('\n'), soon).toContain('agent bravo');
  const wake = s.wakes().join('\n');
  expect(wake).toMatch(/agent alpha [^\n]*waits on the orchestrator$/m);
  expect(wake).toMatch(/agent bravo [^\n]*waits on the orchestrator$/m);
  const kept = () =>
    s.db((open) =>
      open
        .prepare('SELECT text FROM main_context WHERE text IS NOT NULL')
        .all()
        .map((row) => (row as { text: string }).text)
        .join('\n'),
    );
  await expect.poll(kept, soon).toMatch(/agent alpha [^\n]*waits on the orchestrator$/m);
  expect(kept()).toMatch(/agent bravo [^\n]*waits on the orchestrator$/m);
}, 45_000);

const failedItem = async (s: Awaited<ReturnType<typeof boot>>) =>
  (await s.pending()).find((item) => item.type === 'failed');

test('an agent whose turn fails wakes its owner, and is the user’s once left there', async () => {
  const s = await boot();
  await s.led();
  await s.say('fail now', 'alpha');

  await expect.poll(() => s.wakes().join('\n'), soon).toContain('alpha');
  await expect.poll(async () => (await failedItem(s))?.expected?.who, soon).toBe('human');
  const item = (await failedItem(s))!;
  expect(item.text).toContain('nothing retries by itself');
  expect(item.options.map(({ id }) => id)).toEqual(['next:resume', 'next:close']);
  const wake = s.wakes().find((text) => text.includes('alpha'))!;
  expect(wake).toContain('failed:');
  expect(wake).toContain('agent_modify');
  expect(wake).not.toContain('waits on the human');
  expect(wake).toContain('waits on the orchestrator');

  await s.reply(item.id, 'next:resume');
  await expect.poll(() => failedItem(s), soon).toBeUndefined();

  // It worked again, so the next failure is told too.
  await s.say('fail again', 'alpha');
  await expect.poll(async () => (await failedItem(s))?.expected?.who, soon).toBe('human');
});

test('with no owner to act, a failed turn is the user’s at once', async () => {
  const s = await boot();
  await s.say('hello');
  await s.client().request('agent.create', {
    session: s.id,
    name: 'solo',
    task: 'Look',
    kind: 'research',
    mode: 'cold',
    mission: 'Look',
  });
  await s.started('solo');
  await expect.poll(() => s.sent('solo').length, soon).toBeGreaterThan(0);
  await s.say('fail now', 'solo');

  await expect.poll(async () => (await failedItem(s))?.agent, soon).toBe('solo');
});

test('a second failed turn that no message opened is told too', async () => {
  const s = await boot();
  await s.led();
  await s.say('fail now', 'alpha');
  await expect.poll(async () => (await failedItem(s))?.expected?.who, soon).toBe('human');
  const runner = s.runnersOf('alpha').at(-1)!;
  runner.report({ type: 'message', messageId: 'm1', role: 'assistant', text: 'the command ended' });
  await expect.poll(() => failedItem(s), soon).toBeUndefined();
  runner.report({ type: 'error', message: 'overloaded again' });
  runner.report({ type: 'turn-end', reason: 'failed' });

  await expect.poll(async () => (await failedItem(s))?.text, soon).toContain('overloaded again');
});

test('a message refused by a live runner leaves no failure once it answers again', async () => {
  const s = await boot();
  await s.led();
  await expect.poll(() => s.sent('alpha').length, soon).toBeGreaterThan(0);
  const runner = s.runnersOf('alpha').at(-1)!;
  runner.report({ type: 'message', messageId: 'm1', role: 'assistant', text: 'at work' });
  runner.report({ type: 'turn-end', reason: 'done' });
  const send = runner.send.bind(runner);
  runner.send = () => Promise.reject(new Error('refused'));
  await s.client().request('agent.modify', { session: s.id, agent: 'alpha', text: 'go' });
  await expect.poll(async () => (await failedItem(s))?.text, soon).toContain('refused');
  runner.send = send;
  runner.report({ type: 'message', messageId: 'm2', role: 'assistant', text: 'still here' });

  await expect.poll(() => failedItem(s), soon).toBeUndefined();
});

test('a commit waits for nobody while its job has steps to finish, then counts from the last', async () => {
  const s = await boot();
  const words_ = 'apply and commit at the end';
  const args = {
    title: 'Export CSV',
    words: words_,
    steps: [building('s1', 'alpha'), research('s2', 'bravo')],
  };
  await s.say(`call job_start ${JSON.stringify(args)}`);
  await expect.poll(() => s.leads().length, soon).toBe(1);
  await s.started(s.lead().name);
  await handInChange(s, 'alpha');
  await s.call('agent_apply', { agents: ['alpha'], words: words_ });
  await expect.poll(() => s.agent('alpha').status, soon).toBe('test');
  const past = new Date(Date.now() - 11 * 60_000).toISOString();
  s.db((open) => {
    open.prepare("UPDATE agents SET status_since = ? WHERE name = 'alpha'").run(past);
    open.prepare('UPDATE job_steps SET updated_at = ?').run(past);
  });
  const commit = async () => (await applyItem(s, 'alpha'))?.who;
  expect(await commit()).toBe('owner');
  // Past its ten minutes and still the owner's: the server does not read the list in a loop.
  const timers = vi.spyOn(globalThis, 'setTimeout');
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  const atOnce = timers.mock.calls.filter(([, delay]) => delay === 0).length;
  timers.mockRestore();
  expect(atOnce).toBeLessThan(5);
  const settled = (at: string) =>
    s.db((open) =>
      open.prepare("UPDATE job_steps SET status = 'done', updated_at = ? WHERE id = 's2'").run(at),
    );
  settled(new Date().toISOString());
  expect(await commit()).toBe('owner');
  settled(past);
  expect(await commit()).toBe('human');
}, 45_000);

test('cut twice by a token limit it has not failed, and it starts nothing by itself', async () => {
  const s = await boot();
  await s.led();
  const name = s.lead().name;
  for (let cut = 0; cut < 2; cut++) {
    const before = s.runnersOf(name).length;
    await s.say('open', name);
    await expect.poll(() => s.runnersOf(name).length, soon).toBeGreaterThan(before);
    const runner = s.runnersOf(name).at(-1)!;
    await expect.poll(() => runner.sent.length, soon).toBeGreaterThan(0);
    runner.outOfTokens({ until: new Date(Date.now() + 1500).toISOString() });
    await expect.poll(() => runner.closed, soon).toBe(true);
    await quiet();
    expect(s.runnersOf(name)).toHaveLength(before + 1);
    expect(s.lead().stop_cause).toContain('out of tokens');
    await quiet();
  }
});

// Cut in a turn, with a message it has not read.
async function cutLead(s: Booted, limit: { until?: string; models?: string[] }) {
  await s.led();
  const name = s.lead().name;
  const before = s.runnersOf(name).length;
  await s.say('open', name);
  await expect.poll(() => s.runnersOf(name)[before]?.sent.length ?? 0, soon).toBeGreaterThan(0);
  const runner = s.runnersOf(name)[before]!;
  runner.holding = true;
  const unsent: string[] = [];
  s.client().on('chat.withdrawn', ({ reason }) => unsent.push(reason));
  await s.say('keep the ttl short', name);
  await expect.poll(() => runner.unread.length, soon).toBe(1);
  runner.outOfTokens(limit);
  await expect.poll(() => runner.closed, soon).toBe(true);
  const later = () => s.runnersOf(name).slice(before + 1);
  const got = () =>
    later()
      .flatMap((one) => one.sent)
      .filter((input) => input.text.includes('keep the ttl short')).length;
  return { name, later, got, unsent };
}

const ask = async (s: Booted) => (await s.pending()).find((item) => item.id.startsWith('limit:'));

test.each([
  ['no answer', false, false],
  ['no answer, a restart between', false, true],
  ['Do nothing', true, false],
  ['Do nothing, a restart between', true, true],
])('a cut orchestrator never wakes by itself: %s', async (_, answers, restarts) => {
  const s = await boot();
  // A model the limit does not name: a refused turn is enough.
  const until = new Date(Date.now() + 1500).toISOString();
  const { name, later } = await cutLead(s, { until, models: ['none'] });
  if (answers) await s.reply((await ask(s))!.id, 'limit:nothing');
  if (restarts) await s.restart();
  await new Promise((resolve) => setTimeout(resolve, 2000));
  await quiet();
  expect(later()).toEqual([]);
  expect(s.lead().stop_cause).toContain('out of tokens');
  expect(s.sent(name).filter((text) => text.includes('keep the ttl short'))).toHaveLength(1);
});

const ways: [string, (s: Booted, name: string) => Promise<unknown>][] = [
  ['Wait and resume', async (s) => s.reply((await ask(s))!.id, 'limit:wait')],
  ['a message', (s, name) => s.say('go on', name)],
  [
    'a resume by hand',
    async (s, name) => {
      await s.reply((await ask(s))!.id, 'limit:nothing');
      await s.client().request('agent.resume', { session: s.id, agents: [name] });
    },
  ],
];

test.each(ways.flatMap(([way, back]) => [[way, back, false] as const, [way, back, true] as const]))(
  'a cut orchestrator goes on with %s, restart: %s',
  async (_, back, restarts) => {
    const s = await boot();
    const until = new Date(Date.now() + 2500).toISOString();
    const { name, later, got, unsent } = await cutLead(s, { until });
    if (restarts) await s.restart();
    await back(s, name);
    await expect.poll(got, { timeout: 15_000 }).toBe(1);
    await quiet();
    expect(got()).toBe(1);
    expect(later().length).toBeGreaterThan(0);
    expect(s.lead().stop_cause).toBeNull();
    expect(unsent).toEqual([]);
  },
);

test.each([
  ['Start now', true],
  ['Wait and resume, once tokens are seen back', false],
])('with no time, a cut orchestrator goes on with %s', async (_, byHand) => {
  const s = await boot();
  const { name, got } = await cutLead(s, {});
  if (byHand) {
    await s.client().request('agent.resume', { session: s.id, agents: [name] });
  } else {
    expect((await ask(s))!.options.map((one) => one.id)).toEqual([
      'limit:nothing',
      'limit:substitute',
    ]);
    await s.say('hello');
    await expect.poll(async () => (await ask(s))?.options[0]?.id, soon).toBe('limit:wait');
    await quiet();
    expect(got()).toBe(0);
    await s.reply((await ask(s))!.id, 'limit:wait');
  }
  await expect.poll(got, { timeout: 15_000 }).toBe(1);
  await quiet();
  expect(got()).toBe(1);
});

test('substitute puts a new orchestrator in place of a cut one', async () => {
  const s = await boot({ equivalents: { 'claude-code/none': 'claude-code/haiku' } });
  const until = new Date(Date.now() + 3_600_000).toISOString();
  const { name } = await cutLead(s, { until, models: ['none'] });
  const { id } = s.lead();

  await s.reply((await ask(s))!.id, 'limit:substitute');

  const open = () => s.rows("role = 'orchestrator' AND status != 'closed'");
  await expect.poll(() => open()[0]!.name, soon).not.toBe(name);
  const next = () => s.runnersOf(open()[0]!.name).filter((runner) => runner.opts.model === 'haiku');
  const read = () =>
    next()
      .flatMap((runner) => runner.sent)
      .filter((input) => input.text.includes('keep the ttl short')).length;
  await expect.poll(read, { timeout: 15_000 }).toBe(1);
  await quiet();
  expect(read()).toBe(1);
  expect(open().map((one) => one.id)).toEqual([id]);
  expect(next()[0]!.sent[0]!.text).toContain('You take over');
});

test('a close keeps what a held orchestrator has not read, sent once it goes on', async () => {
  const s = await boot();
  const { name, got, unsent } = await cutLead(s, {});
  await s.client().request('session.close', { session: s.id });
  await s.client().request('session.resume', { session: s.id });
  expect(s.lead().stop_cause).toContain('out of tokens');
  expect(got()).toBe(0);
  await s.client().request('agent.resume', { session: s.id, agents: [name] });
  await expect.poll(got, { timeout: 15_000 }).toBe(1);
  await quiet();
  expect(got()).toBe(1);
  expect(unsent).toEqual([]);
});

test.each([
  ['the session reopened', (s: Booted) => s.client().request('session.resume', { session: s.id })],
  [
    'a resume by hand',
    (s: Booted, name: string) =>
      s.client().request('agent.resume', { session: s.id, agents: [name] }),
  ],
])(
  'closed after Wait and resume, no limit opens the session again: %s lets it go on',
  async (_, back) => {
    const s = await boot();
    const until = new Date(Date.now() + 2500).toISOString();
    const { name, later, got, unsent } = await cutLead(s, { until });
    await s.reply((await ask(s))!.id, 'limit:wait');
    await s.client().request('session.close', { session: s.id });
    // Past the time: nothing runs, after a restart either.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await s.reboot();
    await quiet();
    expect(later()).toEqual([]);
    expect(got()).toBe(0);
    await back(s, name);
    await expect.poll(got, { timeout: 15_000 }).toBe(1);
    await quiet();
    expect(got()).toBe(1);
    expect(unsent).toEqual([]);
  },
  45_000,
);

test('a server that stops keeps Wait and resume of a cut orchestrator', async () => {
  const s = await boot();
  const { got } = await cutLead(s, { until: new Date(Date.now() + 2500).toISOString() });
  await s.reply((await ask(s))!.id, 'limit:wait');
  await s.reboot();
  await expect.poll(got, { timeout: 15_000 }).toBe(1);
}, 45_000);

const applyStates = (s: Booted) =>
  s.db((open) =>
    (open.prepare('SELECT state FROM applies ORDER BY id').all() as { state: string }[]).map(
      (row) => row.state,
    ),
  );

// A call of the orchestrator in a turn no message of the user opened or joined.
async function ownCall(s: Booted, name: string, args: Record<string, unknown>): Promise<string> {
  const { url, token } = s.runnersOf(s.lead().name).at(-1)!.opts.mcp;
  const mcp = new McpClient({ name: 'fake-agent', version: '0.0.0' });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  const said = await mcp.callTool({ name, arguments: args });
  await mcp.close();
  return JSON.stringify(said.content);
}

const WORDS = 'apply and commit at the end';

async function building1(s: Booted) {
  const args = {
    title: 'Export CSV',
    words: WORDS,
    steps: [building('s1', 'alpha'), research('s2', 'bravo')],
  };
  await s.say(`call job_start ${JSON.stringify(args)}`);
  await expect.poll(() => s.leads().length, soon).toBe(1);
  await s.started(s.lead().name);
}

test('the orchestrator sends a conflicted apply back, and it applies after the hand-in', async () => {
  const s = await boot();
  await building1(s);
  await s.started('alpha');
  const repo = join(s.host.env.RUCHER_HOME!, 'repos', 'shop-api');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      stdio: 'ignore',
    });
  writeFileSync(join(repo, 'alpha.txt'), 'mine\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'mine');
  const space = await handInChange(s, 'alpha');
  await s.call('agent_apply', { agents: ['alpha'], words: WORDS });
  // The server sends it back twice by itself.
  for (let round = 0; round < 2; round++) {
    await expect.poll(() => s.agent('alpha').status, soon).toBe('running');
    await s.handIn('alpha');
  }
  await expect
    .poll(() => applyItem(s, 'alpha'), soon)
    .toMatchObject({ who: expect.stringMatching(/owner|human/) });
  await expect.poll(() => applyStates(s), soon).toEqual(['blocked']);

  expect(await s.call('unblock', { name: 'alpha', choice: 'send-back' })).toContain('sent-back');
  await expect.poll(() => s.agent('alpha').status, soon).toBe('running');
  writeFileSync(join(space, 'alpha.txt'), 'mine\nx\n');
  await s.handIn('alpha');

  await expect.poll(() => applyStates(s), soon).toEqual(['applied']);
}, 60_000);

test('the orchestrator starts a blocked step again, and lifts only a stop of its own', async () => {
  const s = await boot();
  await s.led();
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  const item = async () => (await s.pending()).find((entry) => entry.id.startsWith('step:'));
  await expect.poll(item, soon).toBeDefined();
  expect(await s.call('unblock', { step: 's1', choice: 'start' })).toContain('starts again');
  await expect.poll(() => s.rows("name = 'alpha'").length, soon).toBe(2);

  const job = s.lead().job;
  await s.call('agent_interrupt', { job });
  expect(await s.call('unblock', { job, choice: 'resume' })).toContain('only they let it go on');
}, 60_000);

test('a closed agent’s apply is the user’s, whom the orchestrator cannot stand in for', async () => {
  const s = await boot();
  await building1(s);
  await handInChange(s, 'alpha');
  await s.call('agent_apply', { agents: ['alpha'], words: WORDS });
  await expect.poll(() => applyStates(s), soon).toEqual(['applied']);
  const both = { agents: ['alpha', 'bravo'], unapply: true, words: WORDS };
  s.host.harness.holdAgents = true;
  const turns = s.wakes().length;
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await expect.poll(() => s.wakes().length, soon).toBeGreaterThan(turns);

  expect(await ownCall(s, 'agent_apply', both)).toContain('alpha is closed');

  expect(applyStates(s)).toEqual(['applied']);
  await s.client().request('apply.unapply', { session: s.id, agent: 'alpha' });
  expect(applyStates(s)).toEqual(['unapplied']);
}, 60_000);

test('a user’s turn that is cut leaves none of their say to the next one', async () => {
  const s = await boot();
  await building1(s);
  await handInChange(s, 'alpha');
  await s.call('agent_apply', { agents: ['alpha'], words: WORDS });
  await expect.poll(() => applyStates(s), soon).toEqual(['applied']);
  const both = { agents: ['alpha', 'bravo'], unapply: true, words: WORDS };
  const runner = await busy(s);
  s.host.harness.holdAgents = true;
  (runner as unknown as { output: { close(): void } }).output.close();
  const turns = s.wakes().length;
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await expect.poll(() => s.wakes().length, soon).toBeGreaterThan(turns);

  expect(await ownCall(s, 'agent_apply', both)).toContain('alpha is closed');
}, 60_000);

test('taking several agents’ work back says what came of each', async () => {
  const s = await boot();
  await building1(s);
  await handInChange(s, 'alpha');
  await s.call('agent_apply', { agents: ['alpha'], words: WORDS });
  await expect.poll(() => applyStates(s), soon).toEqual(['applied']);
  await s.started('bravo');

  const said = await s.call('agent_apply', {
    agents: ['alpha', 'bravo'],
    unapply: true,
    words: WORDS,
  });

  expect(said).toContain('alpha: taken back');
  expect(said).toContain('bravo: not taken back');
  expect(applyStates(s)).toEqual(['unapplied']);
}, 60_000);
