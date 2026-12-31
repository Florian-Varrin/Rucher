import { expect, test } from 'vite-plus/test';
import {
  step,
  plan,
  soon,
  quiet,
  boot,
  type Booted,
  research,
  review,
  building,
  handInChange,
  applyItem,
  words,
  BUILD,
} from './orchestrator-fixture.ts';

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
});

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
});

test('under a permission to apply, the orchestrator keeps what a passing review frees', async () => {
  const s = await boot();
  await reviewedAfterAFix(s, () => allowApply(s));
  await quiet();
  expect((await applyItem(s, 'alpha'))?.who).toBe('owner');
});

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
});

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
});

test('under a permission to apply, pass_up under its own name leaves the applies', async () => {
  const s = await boot();
  await passUpOwn(s, () => allowApply(s));
  // Its hand-in is read in the next turn, which leaves it.
  await expect
    .poll(() => applyItem(s, 'alpha'), soon)
    .toEqual({ who: 'human', why: 'the orchestrator did not decide' });
});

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
});

test('without them an apply goes straight to the user and wakes nobody', async () => {
  const s = await boot();
  await s.led(plan(step('s1', 'alpha'), step('s2', 'bravo')).replace('research', 'implement'));
  await handInChange(s, 'alpha');
  await expect
    .poll(() => applyItem(s, 'alpha'), soon)
    .toEqual({ who: 'human', why: "to apply needs the user's words" });
  await quiet();
  expect(s.wakes()).toEqual([]);
});

const TYPED = 'export CSV, apply and commit at the end';

test('what was typed to launch a plan is its job’s words, which its orchestrator gets', async () => {
  const s = await boot();
  await s.approve(BUILD, { typed: TYPED });
  await s.started('alpha');
  expect(words(s)).toEqual([{ words: TYPED, source: 'mission' }]);
  await s.started(s.lead().name);
  expect(s.sent(s.lead().name)[0]).toContain(JSON.stringify(TYPED));
  await handInChange(s, 'alpha');
  await expect.poll(() => s.wakes().join('\n'), soon).toContain('agent alpha');
});

test('typed words leave a job the session leads to the user', async () => {
  const s = await boot();
  await s.approve(plan(step('s1', 'alpha')).replace('research', 'implement'), { typed: TYPED });
  await handInChange(s, 'alpha');
  await expect
    .poll(() => applyItem(s, 'alpha'), soon)
    .toEqual({ who: 'human', why: "to apply needs the user's words" });
});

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
});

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
});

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
});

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
});
