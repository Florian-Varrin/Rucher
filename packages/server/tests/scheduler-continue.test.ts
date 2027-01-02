import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { addWorkspaceRepo } from '@rucher/core';
import { rucherPaths } from '@rucher/system';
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

const configure = (s: Awaited<ReturnType<typeof boot>>, config: object) =>
  writeFileSync(join(rucherPaths(s.host.env).config, 'config.json'), JSON.stringify(config));

const ids = async (s: Awaited<ReturnType<typeof boot>>) =>
  (await s.pending()).map((item) => item.id);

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

test.each([
  ['light', 'heavy', 1],
  ['very heavy', 'light', 4],
])(
  'the agent that goes on takes the load approved for that step, %s',
  async (load, before, level) => {
    const s = await boot(AUTO);
    await s.approve(
      plan(
        research('s1', 'alpha', `, load: ${before}`),
        implement('s2', 'bravo', `, load: ${load}, continue: s1`),
      ),
    );
    await s.started('alpha');
    await s.handIn('alpha');
    const item = (await s.pending()).find((entry) => entry.agent === 'alpha')!;
    await s.reply(item.id, 'step:accept');
    await expect.poll(() => s.steps()).toEqual({ s1: 'done', s2: 'running' });
    expect(
      s.db((open) => open.prepare("SELECT level FROM agents WHERE name = 'alpha'").get()),
    ).toMatchObject({ level });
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
});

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
});

test('a broken waves.launch keeps the last valid value, and leaves what waits readable', async () => {
  const s = await boot(AUTO);
  await s.approve(plan(research('s1', 'alpha'), research('s2', 'bravo', ', deps: [s1]')));
  await s.started('alpha');
  unconfirm(s);
  configure(s, { waves: { launch: 'never' } });
  await s.handIn('alpha');
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await s.started('bravo');
  expect((await s.pending()).filter((item) => item.id.startsWith('wave:'))).toEqual([]);
});

test('steps that are ready in a session not open say they wait for it', async () => {
  const s = await boot(AUTO);
  await s.approve(plan(research('s1', 'alpha'), research('s2', 'bravo', ', deps: [s1]')));
  await s.started('alpha');
  await s.handIn('alpha');
  await s.client().request('session.close', { session: s.id });
  await s.client().request('agent.close', { session: s.id, agent: 'alpha' });
  await expect.poll(() => ids(s)).toContain(`closed:${s.job()}`);
  expect(s.named()).toEqual(['ttl', 'alpha']);
});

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
});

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
});

test('archiving skips the steps nobody started', async () => {
  const s = await boot(AUTO);
  await s.approve(plan(research('s1', 'alpha'), research('s2', 'bravo', ', deps: [s1]')));
  await s.started('alpha');
  await s.client().request('session.close', { session: s.id });
  await s.client().request('session.archive', { session: s.id });
  expect(s.steps()).toEqual({ s1: 'skipped', s2: 'skipped' });
});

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
});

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
});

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
});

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
});
