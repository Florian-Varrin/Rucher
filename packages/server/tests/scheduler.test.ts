import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { step, plan, AUTO, boot, implement, research, unconfirm } from './scheduler-fixture.ts';

const WAVES = plan(
  implement('s1', 'alpha'),
  implement('s2', 'bravo'),
  implement('s3', 'charlie', ', deps: [s1, s2]'),
  research('s4', 'delta', ', deps: [s3]'),
  research('s5', 'echo', ', deps: [s3]'),
);

test('steps start once what they wait for is applied, across a restart, each once', async () => {
  const s = await boot(AUTO);
  await s.approve(WAVES);
  await s.started('alpha');
  await s.started('bravo');
  s.change('alpha', 'a.txt');
  s.change('bravo', 'b.txt');
  await s.handIn('alpha');
  await s.handIn('bravo');
  await s.apply('alpha');
  // Handed in is not enough, and one of two is not either.
  expect(s.steps()).toMatchObject({ s1: 'applied', s2: 'handed-in', s3: 'pending' });
  await s.apply('bravo');
  await s.started('charlie');
  const cwd = s.runnersOf('charlie')[0]!.opts.cwd;
  expect([join(cwd, 'a.txt'), join(cwd, 'b.txt')].every((file) => existsSync(file))).toBe(true);

  await s.restart();
  expect(s.steps()).toMatchObject({ s3: 'running', s4: 'pending', s5: 'pending' });
  await s.client().request('agent.resume', { session: s.id, agents: ['charlie'] });
  s.change('charlie', 'c.txt');
  await s.handIn('charlie');
  await s.apply('charlie');
  await s.started('delta');
  await s.started('echo');
  expect(s.named()).toEqual(['ttl', 'alpha', 'bravo', 'charlie', 'delta', 'echo']);
});

test('a server stopped between the write and the start of an agent starts it, once', async () => {
  const s = await boot(AUTO);
  await s.approve(plan(research('s1', 'alpha'), research('s2', 'bravo', ', deps: [s1]')));
  await s.started('alpha');
  await s.restart(() =>
    s.db((open) => {
      open.exec("DELETE FROM events WHERE type = 'launched' AND agent = 'alpha'");
      open.exec("UPDATE agents SET harness_ref = NULL WHERE name = 'alpha'");
    }),
  );
  await expect.poll(() => s.runnersOf('alpha').length, { timeout: 5_000 }).toBe(2);
  await s.restart();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(s.runnersOf('alpha')).toHaveLength(2);
  expect(s.named()).toEqual(['ttl', 'alpha']);
});

test('two loops run at once in one job, each with its rounds', async () => {
  const s = await boot(AUTO);
  const review = (id: string, title: string, back: string) =>
    step(id, title, `kind: review, target: ${back}, loop: { back: ${back}, rounds: 2 }`);
  await s.approve(
    plan(
      implement('s1', 'alpha'),
      implement('s2', 'bravo'),
      review('r1', 'charlie', 's1'),
      review('r2', 'delta', 's2'),
      research('s3', 'echo', ', deps: [r1, r2]'),
    ),
  );
  await s.started('alpha');
  await s.started('bravo');
  await s.handIn('alpha');
  await s.handIn('bravo');
  await s.started('charlie');
  await s.started('delta');
  const findings = [{ severity: 'blocking', text: 'never expires', location: 'a.txt:1' }];
  for (const name of ['charlie', 'delta']) await s.handIn(name, { findings });
  for (const agent of ['charlie', 'delta']) {
    const sent = await s.client().request('findings.decide', {
      session: s.id,
      agent,
      decisions: [{ n: 1, decision: 'sent' }],
    });
    expect(sent).toMatchObject({ outcome: 'looping', round: { used: 1, rounds: 2 } });
  }
  expect(s.steps()).toMatchObject({ s1: 'running', s2: 'running', s3: 'pending' });
  expect(s.db(rounds)).toEqual({ r1: 1, r2: 1 });

  // The reworks come in, the reviewers check again and are closed, then both are applied.
  for (const [looper, back] of [
    ['charlie', 'alpha'],
    ['delta', 'bravo'],
  ] as const) {
    s.change(back, `${back}.txt`);
    await s.handIn(back);
    await s.client().request('agent.modify', { session: s.id, agent: looper, text: 'check' });
    await s.handIn(looper);
    await s.client().request('agent.close', { session: s.id, agent: looper });
  }
  // Reviewed is not applied: the step after both waits for their code.
  expect(s.steps()).toMatchObject({ r1: 'done', r2: 'done', s3: 'pending' });
  await s.apply('alpha');
  await s.apply('bravo');
  await s.started('echo');
  // No step of an approved plan wakes the session's model.
  await s.say('what now');
  const main = s.host.harness.runners.find((runner) => !runner.opts.agent);
  const read = (main?.sent ?? []).map((input) => input.text).join('\n');
  // They are the orchestrator's to read, not the session's.
  expect(read).not.toContain('step s1 started');
  const lead = () =>
    s.host.harness.runners
      .flatMap((runner) => runner.sent)
      .filter((input) => input.text.startsWith('<rucher-wake job='))
      .map((input) => input.text)
      .join('\n');
  await expect.poll(lead, { timeout: 8_000 }).toContain('agent alpha step s1 started');
  expect(read).not.toMatch(/<rucher-wake ends="[^"]*(alpha|bravo|charlie|delta|echo)/);
});

const rounds = (open: DatabaseSync) =>
  Object.fromEntries(
    (
      open.prepare("SELECT id, round FROM job_steps WHERE id LIKE 'r%'").all() as {
        id: string;
        round: number;
      }[]
    ).map((row) => [row.id, Number(row.round)]),
  );

test('an approved plan of three waves asks nothing', async () => {
  const s = await boot();
  await s.approve(
    plan(
      research('s1', 'alpha'),
      research('s2', 'bravo', ', deps: [s1]'),
      research('s3', 'charlie', ', deps: [s2]'),
    ),
  );
  for (const [name, next] of [
    ['alpha', 'bravo'],
    ['bravo', 'charlie'],
  ] as const) {
    await s.started(name);
    await s.handIn(name);
    await s.client().request('agent.close', { session: s.id, agent: name });
    await s.started(next);
    expect((await s.pending()).filter((item) => item.id.startsWith('wave:'))).toEqual([]);
  }
});

test('a wave asks once, and a step that cannot run holds only those after it', async () => {
  const s = await boot();
  await s.approve(
    plan(
      research('s1', 'alpha'),
      research('s2', 'bravo', ', deps: [s1]'),
      research('s3', 'charlie', ', deps: [s1]'),
      research('s4', 'delta', ', deps: [s2]'),
    ),
  );
  await s.started('alpha');
  unconfirm(s);
  await s.handIn('alpha');
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  const asked = async () => (await s.pending()).filter((item) => item.id.startsWith('wave:'));
  await expect
    .poll(async () => (await asked()).map((item) => item.text))
    .toEqual(['Steps: s2, s3']);
  expect(s.named()).toEqual(['ttl', 'alpha']);

  // Its harness is gone since the approval.
  s.db((open) =>
    open.exec(
      "UPDATE job_steps SET definition = json_set(definition, '$.run.harness', 'grok-build') WHERE id = 's2'",
    ),
  );
  await s.reply((await asked())[0]!.id, 'wave:start');
  await s.started('charlie');
  await expect.poll(() => s.steps()['s2']).toBe('blocked');
  const held = (await s.pending()).find((item) => item.id === `step:${s.job()}:s2`)!;
  expect(held.text).toContain('grok-build');
  expect(held.text).toContain('Waiting for it: s4');

  await s.reply(held.id, 'step:skip');
  expect(s.steps()).toMatchObject({ s2: 'skipped', s4: 'pending' });
  await expect.poll(async () => (await asked()).map((item) => item.text)).toEqual(['Steps: s4']);
  await s.reply((await asked())[0]!.id, 'wave:start');
  await s.started('delta');
});

test('a dropped agent holds its step, which starts again by hand', async () => {
  const s = await boot(AUTO);
  await s.approve(plan(research('s1', 'alpha'), research('s2', 'bravo', ', deps: [s1]')));
  await s.started('alpha');
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await expect.poll(() => s.steps()).toEqual({ s1: 'blocked', s2: 'pending' });
  await s.client().request('job.step', {
    session: s.id,
    job: s.job(),
    step: 's1',
    action: 'start',
  });
  await expect.poll(() => s.named(), { timeout: 5_000 }).toEqual(['ttl', 'alpha', 'alpha']);
});

test('a stopped job and a closed session start nothing until they go on', async () => {
  const s = await boot(AUTO);
  await s.approve(plan(research('s1', 'alpha'), research('s2', 'bravo', ', deps: [s1]')));
  await s.started('alpha');
  await s.handIn('alpha');
  await s.client().request('job.stop', { session: s.id, job: s.job() });
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(s.named()).toEqual(['ttl', 'alpha']);
  expect((await s.pending()).map((item) => item.id)).toContain(`job:${s.job()}`);

  await s.client().request('session.close', { session: s.id });
  await s.client().request('job.resume', { session: s.id, job: s.job() });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(s.named()).toEqual(['ttl', 'alpha']);
  await s.client().request('session.resume', { session: s.id });
  await s.started('bravo');
});

test('a fork step blocks once the session changed model, and only it', async () => {
  const s = await boot(AUTO);
  await s.say('hello');
  await s.approve(
    plan(
      research('s1', 'alpha'),
      research('s2', 'bravo', ', mode: fork, deps: [s1]'),
      research('s3', 'charlie', ', deps: [s1]'),
    ),
  );
  await s.started('alpha');
  await s.handIn('alpha');
  s.db((open) => {
    open.exec("UPDATE sessions SET model = 'other-4-1'");
    open.exec(
      "UPDATE job_steps SET definition = json_set(definition, '$.run.model', 'fake-1') WHERE id = 's2'",
    );
  });
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await s.started('charlie');
  await expect.poll(() => s.steps()['s2']).toBe('blocked');
  expect(s.named()).toEqual(['ttl', 'alpha', 'charlie']);
});

test('an amendment changes the steps not started, at once', async () => {
  const s = await boot(AUTO);
  const FIRST = research('s1', 'alpha');
  await s.approve(plan(FIRST, research('s2', 'bravo', ', deps: [s1]')));
  await s.started('alpha');
  await s.client().request('plan.save', {
    session: s.id,
    agent: 'ttl',
    content: plan(FIRST, research('s2', 'foxtrot', ', deps: [s1]'), research('s3', 'golf')),
    base: 1,
  });
  const item = (await s.pending()).find((entry) => entry.agent === 'ttl')!;
  await s.reply(item.id, 'approve:2');
  await s.started('golf');
  await s.handIn('alpha');
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await s.started('foxtrot');
  expect(s.named()).not.toContain('bravo');
});
