import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test } from 'vite-plus/test';
import { connectOrSpawn } from '@rucher/protocol/node';
import { addWorkspaceRepo } from '@rucher/core';
import { databasePath, rucherPaths } from '@rucher/system';
import { bootHost } from './bare-host.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const step = (id: string, title: string, fields: string) =>
  `  - { id: ${id}, title: ${title}, ${fields}, brief: { goal: g, why: w, done: d } }`;
const plan = (...steps: string[]) =>
  `## Understanding\n\nu\n\n## Plan\n\n\`\`\`yaml\nsteps:\n${steps.join('\n')}\n\`\`\`\n`;
const AUTO = { waves: { launch: 'auto' } };

async function boot(global?: object) {
  const host = await bootHost(global);
  cleanups.push(() => host.stop());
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
  // Each step's status, and how many agents bear its name.
  const steps = () =>
    db((open) =>
      Object.fromEntries(
        (
          open.prepare('SELECT id, status FROM job_steps ORDER BY position').all() as {
            id: string;
            status: string;
          }[]
        ).map((row) => [row.id, row.status]),
      ),
    );
  const named = () =>
    db((open) =>
      (
        open.prepare("SELECT name FROM agents WHERE role = 'agent' ORDER BY id").all() as {
          name: string;
        }[]
      ).map((row) => row.name),
    );
  const job = () =>
    db((open) => Number((open.prepare('SELECT job FROM job_steps').get() as { job: number }).job));

  const runnersOf = (name: string) =>
    host.harness.runners.filter((runner) =>
      runner.sent[0]?.text.startsWith(`You are agent \`${name}\``),
    );
  const started = (name: string) =>
    expect.poll(() => runnersOf(name).length, { timeout: 5_000 }).toBeGreaterThan(0);
  const say = (text: string, name?: string) =>
    client.request('chat.send', {
      session: id,
      target: name ? { to: 'agent', name } : { to: 'main' },
      text,
    });
  const pending = async () => (await client.request('pending.list', { session: id })).items;
  const reply = async (item: string, option: string) =>
    client.request('pending.reply', { session: id, item, option });
  const status = (name: string) =>
    db(
      (open) =>
        (
          open.prepare('SELECT status FROM agents WHERE name = ? ORDER BY id DESC').get(name) as {
            status: string;
          }
        ).status,
    );
  const handIn = async (name: string, extra: object = {}) => {
    const report = host.write(name, extra && 'plan' in extra ? String(extra.plan) : 'Done.\n');
    const { plan: _, ...rest } = extra as { plan?: string };
    await say(`call agent_done ${JSON.stringify({ name, report_path: report, ...rest })}`, name);
    await expect.poll(() => status(name), { timeout: 5_000 }).not.toBe('running');
  };
  const change = (name: string, file: string) => {
    const runner = runnersOf(name)[0]!;
    writeFileSync(join(runner.opts.cwd, file), `${file}\n`);
  };
  const apply = async (name: string) => {
    await client.request('apply.enqueue', { session: id, agents: [name] });
    await expect.poll(() => status(name), { timeout: 10_000 }).toBe('test');
  };
  const approve = async (content: string) => {
    await client.request('agent.create', {
      session: id,
      name: 'ttl',
      task: 'Plan the ttl',
      kind: 'plan',
      mode: 'cold',
      mission: 'Plan the ttl',
    });
    await started('ttl');
    await handIn('ttl', { plan: content });
    const item = (await pending()).find((entry) => entry.agent === 'ttl')!;
    await reply(item.id, 'approve:1');
  };
  const restart = async (between?: () => void) => {
    client.close();
    await host.restart(between);
    await connect();
    await client.request('session.resume', { session: id });
  };
  return {
    client: () => client,
    host,
    id,
    db,
    steps,
    named,
    job,
    runnersOf,
    started,
    say,
    pending,
    reply,
    handIn,
    status,
    change,
    apply,
    approve,
    restart,
  };
}

const implement = (id: string, title: string, more = '') =>
  step(id, title, `kind: implement${more}`);
const research = (id: string, title: string, more = '') => step(id, title, `kind: research${more}`);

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
}, 60_000);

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
}, 30_000);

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
}, 30_000);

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
}, 30_000);

// As an approval left a plan when it was the yes of its first wave only.
const unconfirm = (s: Awaited<ReturnType<typeof boot>>) =>
  s.db((open) => open.exec("DELETE FROM events WHERE type = 'steps_confirmed'"));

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
}, 30_000);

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
}, 30_000);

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
}, 30_000);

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
}, 30_000);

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
}, 30_000);

const configure = (s: Awaited<ReturnType<typeof boot>>, config: object) =>
  writeFileSync(join(rucherPaths(s.host.env).config, 'config.json'), JSON.stringify(config));
const ids = async (s: Awaited<ReturnType<typeof boot>>) =>
  (await s.pending()).map((item) => item.id);
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

test.each(['research', 'plan'])(
  'the agent of a handed in %s step goes on to the step that continues it',
  async (kind) => {
    const s = await boot(AUTO);
    await s.approve(
      plan(
        step('s1', 'alpha', `kind: ${kind}`),
        implement('s2', 'bravo', ', continue: s1'),
        research('s3', 'charlie', ', deps: [s1]'),
      ),
    );
    await s.started('alpha');
    await s.handIn('alpha');
    await settle();
    expect(s.steps()).toEqual({ s1: 'handed-in', s2: 'pending', s3: 'pending' });
    const item = (await s.pending()).find((entry) => entry.agent === 'alpha')!;
    expect(item.options[0]).toMatchObject({ id: 'step:accept', recommended: true });

    await s.reply(item.id, 'step:accept');
    await expect.poll(() => s.steps()).toEqual({ s1: 'done', s2: 'running', s3: 'running' });
    await s.started('charlie');
    // The same agent does both, and no other was made for the second.
    expect(s.named()).toEqual(['ttl', 'alpha', 'charlie']);
    expect(
      s.db((open) =>
        open
          .prepare("SELECT count(DISTINCT agent_id) AS n FROM job_steps WHERE id IN ('s1', 's2')")
          .get(),
      ),
    ).toMatchObject({ n: 1 });
  },
  30_000,
);

test('closing the agent accepts its step, and the step that continued it blocks', async () => {
  const s = await boot(AUTO);
  await s.approve(plan(research('s1', 'alpha'), implement('s2', 'bravo', ', continue: s1')));
  await s.started('alpha');
  await s.handIn('alpha');
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await expect.poll(() => s.steps()).toEqual({ s1: 'done', s2: 'blocked' });
}, 30_000);

test.each(['before', 'after'])(
  'work unapplied %s its agent is closed holds the steps that need it',
  async (when) => {
    const s = await boot(AUTO);
    await s.approve(
      plan(
        implement('s1', 'alpha'),
        implement('s2', 'bravo'),
        implement('s3', 'charlie', ', deps: [s1, s2]'),
      ),
    );
    await s.started('alpha');
    await s.started('bravo');
    s.change('alpha', 'a.txt');
    s.change('bravo', 'b.txt');
    await s.handIn('alpha');
    await s.handIn('bravo');
    await s.apply('alpha');
    const close = () => s.client().request('agent.close', { session: s.id, agent: 'alpha' });
    if (when === 'after') await close();
    await s.client().request('apply.unapply', { session: s.id, agent: 'alpha' });
    if (when === 'before') await close();
    await s.apply('bravo');
    await settle();
    expect(s.steps()).toMatchObject({ s1: 'blocked', s3: 'pending' });
    const held = (await s.pending()).find((item) => item.id === `step:${s.job()}:s1`)!;
    expect(held.text).toContain('unapplied');
  },
  60_000,
);

test('an agent promoted off its plan keeps its step until the new work is in', async () => {
  const s = await boot(AUTO);
  await s.approve(plan(research('s1', 'alpha'), research('s2', 'bravo', ', deps: [s1]')));
  await s.started('alpha');
  await s.handIn('alpha');
  const item = (await s.pending()).find((entry) => entry.agent === 'alpha')!;
  await s.reply(item.id, 'next:promote:implement');
  await settle();
  expect(s.steps()).toEqual({ s1: 'running', s2: 'pending' });
  expect(s.named()).toEqual(['ttl', 'alpha']);
}, 30_000);

test('a broken waves.launch asks, and leaves what waits readable', async () => {
  const s = await boot(AUTO);
  await s.approve(plan(research('s1', 'alpha'), research('s2', 'bravo', ', deps: [s1]')));
  await s.started('alpha');
  unconfirm(s);
  configure(s, { waves: { launch: 'never' } });
  await s.handIn('alpha');
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await expect.poll(() => ids(s)).toContain(`wave:${s.job()}:2`);
}, 30_000);

test('steps that are ready in a session not open say they wait for it', async () => {
  const s = await boot(AUTO);
  await s.approve(plan(research('s1', 'alpha'), research('s2', 'bravo', ', deps: [s1]')));
  await s.started('alpha');
  await s.handIn('alpha');
  await s.client().request('session.close', { session: s.id });
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await expect.poll(() => ids(s)).toContain(`closed:${s.job()}`);
  expect(s.named()).toEqual(['ttl', 'alpha']);
}, 30_000);

test('an agent launched by hand takes the step its dropped agent left', async () => {
  const s = await boot(AUTO);
  await s.approve(plan(research('s1', 'alpha'), research('s2', 'bravo', ', deps: [s1]')));
  await s.started('alpha');
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await expect.poll(() => s.steps()).toEqual({ s1: 'blocked', s2: 'pending' });
  await s.client().request('agent.create', {
    session: s.id,
    name: 'redo',
    task: 'Look again',
    kind: 'research',
    mission: 'Look again',
    job: s.job(),
  });
  await expect.poll(() => s.steps()).toEqual({ s1: 'running', s2: 'pending' });
  await s.started('redo');
  await s.handIn('redo');
  await s.client().request('agent.close', { session: s.id, agent: 'redo' });
  await s.started('bravo');
}, 30_000);

test('how far a step delivers is what the approval found', async () => {
  const s = await boot({ ...AUTO, deliver: 'commit' });
  await s.approve(plan(research('s1', 'alpha'), implement('s2', 'bravo', ', deps: [s1]')));
  await s.started('alpha');
  configure(s, { ...AUTO, deliver: 'pr' });
  await s.handIn('alpha');
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await s.started('bravo');
  const kept = s.db((open) =>
    open.prepare("SELECT kind_def FROM agents WHERE name = 'bravo'").get(),
  ) as { kind_def: string };
  expect(JSON.parse(kept.kind_def)).toMatchObject({ deliver: { level: 'commit' } });
}, 30_000);

test('archiving skips the steps nobody started', async () => {
  const s = await boot(AUTO);
  await s.approve(plan(research('s1', 'alpha'), research('s2', 'bravo', ', deps: [s1]')));
  await s.started('alpha');
  await s.client().request('session.close', { session: s.id });
  await s.client().request('session.archive', { session: s.id });
  expect(s.steps()).toEqual({ s1: 'skipped', s2: 'skipped' });
}, 30_000);

test('accepting a review hands the reviewed work to the step that continues it', async () => {
  const s = await boot(AUTO);
  await s.approve(
    plan(
      implement('s1', 'alpha'),
      step('r1', 'charlie', 'kind: review, target: s1'),
      implement('s2', 'bravo', ', continue: r1'),
      research('s3', 'delta', ', deps: [s1]'),
    ),
  );
  await s.started('alpha');
  s.change('alpha', 'a.txt');
  await s.handIn('alpha');
  await s.started('charlie');
  await s.handIn('charlie');
  const item = (await s.pending()).find((entry) => entry.agent === 'charlie')!;
  expect(item.options[0]).toMatchObject({ id: 'step:accept' });

  await s.reply(item.id, 'step:accept');
  await expect
    .poll(() => s.steps())
    .toEqual({ s1: 'running', r1: 'done', s2: 'running', s3: 'pending' });
  await expect.poll(() => s.status('alpha')).toBe('closed');
  await s.handIn('charlie');
  await s.apply('charlie');
  await s.started('delta');
  expect(existsSync(join(s.host.root, 'repos', 'shop-api', 'a.txt'))).toBe(true);
  expect(s.steps()).toMatchObject({ s1: 'applied', s2: 'applied' });
}, 60_000);

test('no accept choice is offered where the agent could not go on', async () => {
  const s = await boot(AUTO);
  await s.approve(
    plan(
      implement('s1', 'alpha'),
      implement('x1', 'echo'),
      step('r1', 'charlie', 'kind: review, target: s1'),
      implement('s2', 'bravo', ', continue: r1, deps: [x1]'),
    ),
  );
  await s.started('alpha');
  await s.handIn('alpha');
  await s.started('charlie');
  await s.handIn('charlie');
  const item = (await s.pending()).find((entry) => entry.agent === 'charlie')!;
  expect(item.options.map((option) => option.id)).not.toContain('step:accept');
}, 30_000);

test('unapplying a step leaves the accepted one before it', async () => {
  const s = await boot(AUTO);
  await s.approve(plan(research('s1', 'alpha'), implement('s2', 'bravo', ', continue: s1')));
  await s.started('alpha');
  await s.handIn('alpha');
  const item = (await s.pending()).find((entry) => entry.agent === 'alpha')!;
  await s.reply(item.id, 'step:accept');
  await expect.poll(() => s.steps()).toEqual({ s1: 'done', s2: 'running' });
  await expect.poll(() => s.status('alpha')).toBe('running');
  const { path } = s.db((open) =>
    open.prepare("SELECT isolated_space AS path FROM agents WHERE name = 'alpha'").get(),
  ) as { path: string };
  writeFileSync(join(path, 'a.txt'), 'a\n');
  await s.handIn('alpha');
  await s.apply('alpha');
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await s.client().request('apply.unapply', { session: s.id, agent: 'alpha' });
  await expect.poll(() => s.steps()).toEqual({ s1: 'done', s2: 'blocked' });
}, 60_000);

test('no accept choice is offered when no repo says where the next step would work', async () => {
  const s = await boot(AUTO);
  const second = join(s.host.root, 'repos', 'shop-web');
  mkdirSync(second, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: second });
  await s.approve(plan(research('s1', 'alpha'), implement('s2', 'bravo', ', continue: s1')));
  // A plan is not approved while a step names no repository among several.
  addWorkspaceRepo('shop', second, s.host.env);
  await s.started('alpha');
  await s.handIn('alpha');
  const item = (await s.pending()).find((entry) => entry.agent === 'alpha')!;
  expect(item.options.map((option) => option.id)).not.toContain('step:accept');
}, 30_000);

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
}, 60_000);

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
}, 60_000);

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
}, 30_000);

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
}, 30_000);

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
}, 30_000);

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
}, 30_000);
