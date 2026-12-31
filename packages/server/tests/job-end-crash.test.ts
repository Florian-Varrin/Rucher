import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { soon, implement, research, boot, offerOf, child } from './job-end-fixture.ts';

test.each([
  ['committing', 1],
  ['recorded', 1],
  ['told', 0],
] as const)(
  'a server killed while %s leaves one end, its patches gone and no second notification',
  async (point, owed) => {
    const s = await boot();
    await s.start([
      implement('s1', 'alpha'),
      implement('s2', 'bravo'),
      { ...implement('s3', 'golf'), kind: 'review', target: 'job', deps: ['s1', 's2'] },
    ]);
    await s.change('alpha');
    await s.change('bravo');
    await s.applied('alpha', 'bravo');
    await s.atWork('golf');
    await s.handIn('golf');
    const patches = () =>
      execFileSync(
        'find',
        [s.host.root, '-path', '*/repos/*', '-prune', '-o', '-name', '*.patch', '-print'],
        { encoding: 'utf8' },
      ).trim();
    expect(patches()).not.toBe('');
    const pid = join(s.host.root, 'pid');
    const hook = join(s.repo, '.git', 'hooks', 'post-commit');
    if (point === 'committing') {
      writeFileSync(hook, `#!/bin/sh\nkill -9 $(cat ${pid})\n`);
      chmodSync(hook, 0o755);
    }

    s.client().close();
    await s.host.restart(() => {
      const run = spawnSync(
        process.execPath,
        [
          '--experimental-transform-types',
          '--conditions=development',
          child,
          s.host.root,
          s.id,
          point,
          pid,
        ],
        { env: { ...process.env, ...s.host.env }, encoding: 'utf8', timeout: 40_000 },
      );
      expect([run.signal, run.stderr]).toEqual(['SIGKILL', expect.anything()]);
    });
    rmSync(hook, { force: true });
    await s.connect();
    await s.client().request('session.resume', { session: s.id });
    // Nothing recorded an end yet: it is asked again.
    if (point === 'committing') {
      await s
        .client()
        .request('job.done', { session: s.id, job: 1, summary: 'Whole', commit: true });
    }

    await expect.poll(patches, soon).toBe('');
    await expect.poll(() => s.notices.length, soon).toBe(owed);
    expect(s.commits()).toEqual(['Add alpha', 'Add bravo']);
    expect(s.ends()).toBe(1);

    await s.restart();
    await s.client().request('job.done', { session: s.id, job: 1, commit: true });
    expect(s.notices).toHaveLength(owed);
    expect(s.commits()).toEqual(['Add alpha', 'Add bravo']);
  },
);

test('a client is told what it offers, what is missing by agent, and what to ask', async () => {
  const s = await boot();
  const offered = async () => {
    const { workspaces } = await s.client().request('state.snapshot', {});
    return workspaces.flatMap((workspace) => workspace.sessions)[0]!.jobs[0]?.can?.done;
  };
  const end = () => s.client().request('job.done', { session: s.id, job: 1 });
  await s.start([implement('s1', 'alpha'), research('s2', 'bravo', ['s1'])]);
  await s.atWork('alpha');

  const before = await offered();
  expect(before).toEqual({
    hint: 'Left empty, the summary reads "Closed by the user".',
    busy: 'Marking as done…',
    stamp: expect.any(String),
  });
  await expect(end()).rejects.toMatchObject({
    data: {
      missing: expect.arrayContaining([
        { text: 'Step s2 has not started.' },
        { text: 'alpha is still at work.', agent: 'alpha' },
      ]),
    },
  });

  await s.change('alpha');
  expect((await offered())!.stamp).not.toBe(before!.stamp);
  await s.applied('alpha');
  await s.atWork('bravo');
  await s.handIn('bravo');

  await expect(end()).rejects.toMatchObject({
    data: {
      ask: {
        text: 'Applied work of alpha is not committed.',
        choices: [
          { commit: true, label: 'Commit it', busy: 'Committing…' },
          { commit: false, label: 'Leave it applied', busy: 'Marking as done…' },
        ],
      },
    },
  });
  await s.client().request('job.done', { session: s.id, job: 1, commit: false });
  expect(await offered()).toBeUndefined();
});

test('the offer of a job the plan delivers as a commit says it commits', async () => {
  const s = await boot();
  await s.shortJob({ deliver: 'commit' });

  const { workspaces } = await s.client().request('state.snapshot', {});
  const [job] = workspaces.flatMap((workspace) => workspace.sessions)[0]!.jobs;

  expect(job!.can!.done).toMatchObject({
    commits: 'The applied work of alpha is committed first, as the plan delivers it.',
    busy: 'Committing…',
  });
});

test('nothing is committed that the user was not shown', async () => {
  const s = await boot();
  await s.shortJob();
  const end = (stamp: string) =>
    s.client().request('job.done', { session: s.id, job: 1, commit: true, stamp });
  const { stamp } = (await offerOf(s))!;

  await expect(end('shown before')).rejects.toMatchObject({
    message: 'Job 1 holds other work than was shown.',
    data: { stamp, ask: { text: 'Applied work of alpha is not committed.' } },
  });
  expect(s.commits()).toEqual([]);

  await end(stamp!);
  expect(s.commits()).toEqual(['Add alpha']);
});
