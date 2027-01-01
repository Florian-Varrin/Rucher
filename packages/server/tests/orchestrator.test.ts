import { expect, test } from 'vite-plus/test';
import { step, plan, TWO, KEPT, soon, quiet, boot, busy, release } from './orchestrator-fixture.ts';
import type { FakeRunner } from './fake-harness.ts';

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
});

test('approving answers before the orchestrator shows a sign of life', async () => {
  const s = await boot();
  await s.approve(TWO, { before: () => (s.host.harness.slowBoot = true) });
  await expect.poll(() => s.runnersOf(s.lead().name).length, soon).toBe(1);
});

test('an orchestrator that fails to start after an approval is still said', async () => {
  const s = await boot();
  await s.approve(TWO, {
    before: () => (s.host.harness.startError = new Error('no harness')),
  });
  await expect.poll(() => s.lead().stop_cause ?? '', soon).toContain('failed again');
});

test('a harness that cannot fork starts it cold with a written brief', async () => {
  const s = await boot({ fork: false });
  await s.led();
  const [runner] = s.runnersOf(s.lead().name);
  expect(runner!.forkedFrom).toBeUndefined();
  expect(runner!.sent[0]!.text).toContain('read the plan before you decide anything');
  expect(runner!.sent[0]!.text).toMatch(/Plan: \S+\.md/);
});

test('an orchestrator above the soft threshold is compacted before its next judgement, not when asked', async () => {
  const s = await boot();
  s.host.harness.live = {
    turnTokens: 0,
    context: { tokens: 250_000, compactAt: 367_000, window: 400_000, autoCompact: true },
  };
  await s.led();
  await s.started('alpha');
  await s.handIn('alpha');
  const compacted = () =>
    s.runnersOf(s.lead().name).reduce((count, runner) => count + runner.compactions, 0);
  await expect.poll(() => s.wakes().length, soon).toBe(1);
  expect(compacted()).toBe(1);
  expect(s.sent(s.lead().name).some((text) => text.startsWith('/compact '))).toBe(true);
  const asked = compacted();
  await s.say('What is left?', s.lead().name);
  await expect
    .poll(() => s.sent(s.lead().name).some((text) => text.includes('What is left?')), soon)
    .toBe(true);
  expect(compacted()).toBe(asked);
});

test('an orchestrator start slot is not held by its compaction', async () => {
  const s = await boot({ resumeCut: false });
  const names = [
    ['ttl', 'alpha', 'bravo'],
    ['csv', 'charlie', 'delta'],
    ['pdf', 'echo', 'golf'],
  ] as const;
  for (const [name, first, second] of names) {
    await s.approve(plan(step('s1', first), step('s2', second)), { name });
    await s.started(first);
    await s.started(second);
    await expect.poll(() => s.runnersOf(s.lead().name)[0]?.closed, soon).toBe(true);
  }
  s.host.harness.live = {
    turnTokens: 0,
    context: { tokens: 250_000, compactAt: 367_000, window: 400_000, autoCompact: true },
  };
  const resume = s.host.harness.resume.bind(s.host.harness);
  s.host.harness.resume = (id, opts) => {
    const runner = resume(id, opts) as FakeRunner;
    runner.compactHeld = true;
    return runner;
  };
  const leads = () =>
    s.host.harness.runners.filter((runner) =>
      s.leads().some((lead) => lead.id === runner.opts.agent?.id && !runner.closed),
    );
  const before = leads().length;
  for (const [, first] of names) await s.handIn(first);
  await expect.poll(() => leads().length - before, soon).toBe(3);
  await expect.poll(() => leads().filter((runner) => runner.compactions > 0).length, soon).toBe(3);
  expect(leads().every((runner) => runner.compactHeld)).toBe(true);
});

test('a plan of one step stays with the session', async () => {
  const s = await boot();
  await s.approve(plan(step('s1', 'alpha')));
  await s.started('alpha');
  expect(s.leads()).toEqual([]);
  expect(s.owner()).toBe('session');
});

test('a session is woken once every step of a job it leads is finished', async () => {
  const s = await boot();
  await s.approve(plan(step('s1', 'alpha')));
  await s.started('alpha');
  await s.handIn('alpha');
  const finished = () => s.main().sent.filter((input) => /:finished[",]/.test(input.text));
  await expect.poll(() => finished().length, soon).toBe(1);
  await quiet();
  expect(finished()).toHaveLength(1);
});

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
});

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
});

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
});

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
});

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
});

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
});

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
});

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
});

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
});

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
});
