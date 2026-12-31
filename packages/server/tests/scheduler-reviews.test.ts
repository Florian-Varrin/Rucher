import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  step,
  plan,
  AUTO,
  boot,
  implement,
  research,
  unconfirm,
  settle,
} from './scheduler-fixture.ts';

test('reviews of the job and of a range start once all is applied, and a promotion goes on from it', async () => {
  const s = await boot(AUTO);
  const repo = join(s.host.root, 'repos', 'shop-api');
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo });
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  writeFileSync(join(repo, 'README.md'), 'shop, again\n');
  git('commit', '-qam', 'second');
  const loop = 'loop: { back: s1, exhausted: promote implement }';
  await s.approve(
    plan(
      implement('s1', 'alpha'),
      implement('s2', 'bravo'),
      step('r1', 'whole', `kind: review, target: job, deps: [s1, s2], ${loop}`),
      step('r2', 'ranged', "kind: review, target: 'main:HEAD~1..develop', deps: [s1, s2]"),
    ),
  );
  await s.started('alpha');
  await s.started('bravo');
  s.change('alpha', 'a.txt');
  s.change('bravo', 'b.txt');
  await s.handIn('alpha');
  await s.handIn('bravo');
  await settle();
  // A hand-in is not enough.
  expect(s.steps()).toMatchObject({ r1: 'pending', r2: 'pending' });
  await s.apply('alpha');
  await s.apply('bravo');
  const refs = () => String(git('for-each-ref', 'refs/rucher/apply')).split('\n').filter(Boolean);
  const written = refs().length;
  await s.started('ranged');
  await settle();
  // The review of the job reads every other step, so it waits for that one too.
  expect(s.steps()).toMatchObject({ r1: 'pending' });
  await s.handIn('ranged', { findings: [] });
  // Committing closes the agents: what the review still to come reads is kept.
  await s.client().request('apply.commit', { session: s.id, agents: ['alpha'], message: 'alpha' });
  expect(refs()).toHaveLength(written);
  await s.client().request('agent.close', { session: s.id, agent: 'ranged' });
  await s.started('whole');
  // Its diff is written: the committed apply's references go, the one still applied keeps its own.
  await expect.poll(() => refs().length, { timeout: 5_000 }).toBeLessThan(written);
  expect(refs().length).toBeGreaterThan(0);
  const brief = (name: string) => s.runnersOf(name)[0]!.sent[0]!.text;
  const patch = (name: string, file: string) =>
    readFileSync(brief(name).match(new RegExp(`\\S+/targets/\\d+/${file}`))![0], 'utf8');
  expect(brief('whole')).toContain('the whole job');
  expect(patch('whole', 'shop-api.patch')).toContain('+a.txt');
  expect(patch('whole', 'shop-api.patch')).toContain('+b.txt');
  expect(patch('whole', 'shop-api.patch')).not.toContain('again');
  expect(patch('ranged', 'range.patch')).toContain('+shop, again');
  expect(patch('ranged', 'uncommitted.patch')).toContain('+a.txt');

  const findings = [{ severity: 'blocking', text: 'never expires', location: 'a.txt:1' }];
  await s.handIn('whole', { findings });
  const decide = (decision: 'sent' | 'promoted') =>
    s.client().request('findings.decide', {
      session: s.id,
      agent: 'whole',
      decisions: [{ n: 1, decision }],
    });
  await expect(decide('sent')).rejects.toThrow(/reviews the whole job: there is no agent/);
  await decide('promoted');
  await s.client().request('agent.promote', { session: s.id, agent: 'whole', kind: 'implement' });
  const reviewer = s.runnersOf('whole')[0]!.opts.agent!.id;
  const worktree = () =>
    s.host.harness.runners.findLast((runner) => runner.opts.agent?.id === reviewer)!.opts.cwd;
  await expect
    .poll(() => ['a.txt', 'b.txt'].every((file) => existsSync(join(worktree(), file))), {
      timeout: 5_000,
    })
    .toBe(true);
  expect(worktree()).toContain('worktrees');
});

test('a stop right after an apply leaves the review to start again, and the next start sweeps references', async () => {
  const s = await boot(AUTO);
  const repo = join(s.host.root, 'repos', 'shop-api');
  const git = (...args: string[]) => String(execFileSync('git', args, { cwd: repo }));
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  await s.approve(
    plan(implement('s1', 'alpha'), step('r1', 'whole', 'kind: review, target: job, deps: [s1]')),
  );
  await s.started('alpha');
  s.change('alpha', 'a.txt');
  await s.handIn('alpha');
  await s.apply('alpha');
  await s.restart();
  await s.started('whole');
  expect(s.runnersOf('whole')[0]!.sent[0]!.text).toContain('the whole job');

  // As a server stopped before it could drop them.
  const set = (status: string) => () =>
    s.db((open) => open.prepare("UPDATE job_steps SET status = ? WHERE id = 'r1'").run(status));
  const refs = () => git('for-each-ref', 'refs/rucher/apply');
  set('blocked')();
  await s.client().request('apply.commit', { session: s.id, agents: ['alpha'], message: 'alpha' });
  expect(refs()).not.toBe('');
  await s.restart(set('skipped'));
  await expect.poll(refs, { timeout: 5_000 }).toBe('');
});

const shown = async (s: Awaited<ReturnType<typeof boot>>) => {
  const plan = await s.client().request('plan.show', { session: s.id, agent: 'ttl' });
  const steps = Object.fromEntries((plan.steps ?? []).map((view) => [view.step.id, view]));
  return { plan, steps, live: (id: string) => steps[id]!.live! };
};

const progress = async (s: Awaited<ReturnType<typeof boot>>) => {
  const snapshot = await s.client().request('state.snapshot', {});
  return snapshot.workspaces
    .flatMap((workspace) => workspace.sessions)
    .find((view) => view.id === s.id)!
    .jobs.find((job) => job.progress)!.progress;
};

// Its turn stays open, so it is not yet woken for what is handed in.
async function keepLeadBusy(s: Awaited<ReturnType<typeof boot>>) {
  await s.say('ask hold on', 'lead-1');
  await expect
    .poll(() => s.pending().then((items) => items.some((item) => item.type === 'permission')))
    .toBe(true);
}

test('the approved plan says where each step stands, and its choices act', async () => {
  const s = await boot();
  await s.approve(
    plan(
      research('s1', 'alpha'),
      research('s2', 'bravo', ', deps: [s1]'),
      research('s3', 'charlie', ', deps: [s2]'),
    ),
  );
  unconfirm(s);
  await s.started('alpha');
  let now = await shown(s);
  expect(now.live('s1')).toEqual({ text: 'at work', tone: 'working' });
  expect(now.live('s2')).toMatchObject({ text: 'waits for alpha', tone: 'next' });

  s.db((open) =>
    open.exec(
      "UPDATE agents SET waiting_for_room_since = '2026-01-01', note = 'waiting for room: too hot' WHERE name = 'alpha'",
    ),
  );
  expect((await shown(s)).live('s1')).toEqual({
    text: 'held by the machine',
    tone: 'held',
    why: 'too hot',
  });
  s.db((open) => open.exec("UPDATE agents SET waiting_for_room_since = NULL WHERE name = 'alpha'"));

  await keepLeadBusy(s);
  await s.handIn('alpha');
  expect((await shown(s)).live('s1')).toMatchObject({
    text: 'handed in · → orchestrator',
    tone: 'held',
  });
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await expect.poll(async () => (await shown(s)).live('s2').tone).toBe('yours');
  now = await shown(s);
  expect(now.live('s1')).toEqual({ text: 'accepted', tone: 'done' });
  expect(now.live('s2')).toMatchObject({
    text: 'ready · waits for your yes',
    choices: [{ option: 'wave:start', label: 'Start them' }],
  });
  expect(await progress(s)).toEqual({ text: '1 of 3 steps', plan: 'ttl' });

  const [confirm] = now.live('s2').choices!;
  await s.reply(confirm!.item, confirm!.option);
  await s.started('bravo');
  await expect(s.reply(confirm!.item, confirm!.option)).rejects.toThrow();

  await s.client().request('agent.close', { session: s.id, agent: 'bravo' });
  await expect.poll(() => s.steps()['s2']).toBe('blocked');
  now = await shown(s);
  expect(now.live('s2')).toMatchObject({ text: 'blocked', tone: 'yours' });
  expect(now.live('s2').why).toBe('bravo was closed without delivering. Waiting for it: charlie');
  expect(now.live('s2').choices!.map((choice) => choice.option)).toEqual([
    'step:start',
    'step:skip',
  ]);
  const skip = now.live('s2').choices![1]!;
  await s.reply(skip.item, skip.option);
  expect((await shown(s)).live('s2')).toEqual({ text: 'skipped', tone: 'skipped' });
});

test('a step its loop sent back says the round', async () => {
  const s = await boot(AUTO);
  await s.approve(
    plan(
      implement('s1', 'alpha'),
      step('r1', 'charlie', 'kind: review, target: s1, loop: { back: s1, rounds: 2 }'),
    ),
  );
  await s.started('alpha');
  await keepLeadBusy(s);
  await s.handIn('alpha');
  await s.started('charlie');
  await s.handIn('charlie', {
    findings: [{ severity: 'blocking', text: 'never expires', location: 'a.txt:1' }],
  });
  await s.client().request('findings.decide', {
    session: s.id,
    agent: 'charlie',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  const now = await shown(s);
  expect(now.live('s1')).toEqual({ text: 'sent back · round 1 of 2', tone: 'working' });
  expect(now.live('r1')).toMatchObject({ text: 'waits for alpha', tone: 'held' });

  s.change('alpha', 'a.txt');
  await s.handIn('alpha');
  const again = await shown(s);
  expect(again.live('s1')).toMatchObject({ text: 'handed in · → orchestrator', tone: 'held' });
  expect(again.live('r1')).toEqual({
    text: 'ready to check again',
    tone: 'held',
    why: 'Checks again once you send alpha back to it.',
  });
});

test('an amendment that waits marks what differs, over the real states', async () => {
  const s = await boot(AUTO);
  const FIRST = research('s1', 'alpha');
  await s.approve(
    plan(FIRST, research('s2', 'bravo', ', deps: [s1]'), research('s3', 'hotel', ', deps: [s1]')),
  );
  await s.started('alpha');
  await s.client().request('plan.save', {
    session: s.id,
    agent: 'ttl',
    content: plan(FIRST, research('s2', 'foxtrot', ', deps: [s1]'), research('s4', 'golf')),
    base: 1,
  });
  const { plan: read, steps, live } = await shown(s);
  expect(read.amendment).toBe('Version 2 waits for approval: 1 step changed, 1 new, removes hotel');
  expect(steps['s1']!.change).toBeUndefined();
  expect(live('s1')).toEqual({ text: 'at work', tone: 'working' });
  expect(steps['s2']!.change).toBe('changed in version 2');
  expect(live('s2')).toMatchObject({ text: 'waits for alpha' });
  expect(steps['s4']!.change).toBe('new in version 2');
  expect(live('s4')).toMatchObject({ text: 'not approved yet' });

  await s.client().request('plan.save', {
    session: s.id,
    agent: 'ttl',
    content: '## Plan\n\nNothing more.\n',
    base: 2,
  });
  const bare = await shown(s);
  expect(bare.plan.amendment).toBe('Version 3 waits for approval: it has no steps to show');
  expect(Object.keys(bare.steps)).toEqual(['s1', 's2', 's3']);
  expect(bare.live('s1')).toEqual({ text: 'at work', tone: 'working' });
});

test('closing a step’s agent before it hands in wakes the owner for the blocked step', async () => {
  const s = await boot(AUTO);
  await s.approve(plan(research('s1', 'alpha'), research('s2', 'bravo', ', deps: [s1]')));
  await s.started('alpha');

  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });

  const told = () =>
    s.host.harness.runners
      .flatMap((runner) => runner.sent.map((message) => message.text))
      .filter((text) => text.startsWith('<rucher-wake job='))
      .join('\n');
  await expect
    .poll(told, { timeout: 8_000 })
    .toMatch(/step s1 blocked[^\n]*waits on the orchestrator/);
  expect(told().match(/step s1 blocked/g)).toHaveLength(1);
});
