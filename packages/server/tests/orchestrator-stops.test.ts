import { expect, test } from 'vite-plus/test';
import {
  step,
  plan,
  TWO,
  soon,
  quiet,
  boot,
  busy,
  release,
  type Booted,
  read,
  research,
  review,
  jobLine,
} from './orchestrator-fixture.ts';

const stopIt = (s: Booted) =>
  s.client().request('chat.interrupt', {
    session: s.id,
    target: { to: 'agent', name: s.lead().name },
  });

const resumeIt = (s: Booted) =>
  s.client().request('agent.resume', { session: s.id, agents: [s.lead().name] });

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
});

test('stopping everything stops the orchestrator at rest, and wakes nobody', async () => {
  const s = await boot();
  await atWork(s);
  await s.client().request('chat.interrupt', { session: s.id, target: { to: 'all' } });
  await stoppedWithoutAWake(s);
});

test('the session stopping the job stops the orchestrator too', async () => {
  const s = await boot();
  await atWork(s);
  await s.say(`call agent_interrupt ${JSON.stringify({ job: s.lead().job })}`);
  await stoppedWithoutAWake(s);
});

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
});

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
});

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
});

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
});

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
  });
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
});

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
});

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
});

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
});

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
});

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
});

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
});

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
});
