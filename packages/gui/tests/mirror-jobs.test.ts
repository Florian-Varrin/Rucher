// Plans and jobs.
import { expect, test, vi } from 'vite-plus/test';
import { quiet, soon } from './mirror-host.ts';
import { boot, story, open, call, say, PLAN, planned, approve, jobOf } from './mirror-stories.ts';

story('jobs', 'plans and jobs', {}, async (h, step) => {
  await open(h);
  await planned(h, 'ttl');
  const shown = async () =>
    (await call(h, 'plan.show', { agent: 'ttl' })) as { version: number; content: string };
  await step('plan.save', async () => {
    const { version, content } = await shown();
    await call(h, 'plan.save', { agent: 'ttl', base: version, content: `${content}\nMore.\n` });
  });
  await step('plan.setStep', async () => {
    const { version } = await shown();
    await call(h, 'plan.setStep', {
      agent: 'ttl',
      base: version,
      step: 's1',
      field: 'effort',
      value: 'low',
    });
  });
  await step('plan_save', async () => {
    const { version } = await shown();
    return h.tool('plan_save', { name: 'ttl', base: version, content: `${PLAN}\nAgain.\n` });
  });
  await approve(h, 'ttl');
  const job = await jobOf(h, 'alpha');
  await h.check('a job started');
  await step('job.rename', () => call(h, 'job.rename', { job, title: 'Expiry' }));
  await step('job_rename', () => h.tool('job_rename', { job, title: 'Expiry again' }));
  await step('job.stop', () => call(h, 'job.stop', { job }));
  await step('job.resume', () => call(h, 'job.resume', { job }));
  // The stop paused them: each is resumed by name.
  await step('agent.resume', () => call(h, 'agent.resume', { agents: ['alpha', 'bravo'] }));
  await call(h, 'agent.close', { agent: 'bravo' });
  await h.check('a step left without its agent');
  await step('unblock', () => h.tool('unblock', { job, step: 's2', choice: 'start' }));
  await vi.waitFor(async () => expect((await h.agentRow('bravo'))?.status).toBe('running'), soon);
  await call(h, 'agent.close', { agent: 'bravo' });
  await step('job.step', () => call(h, 'job.step', { job, step: 's2', action: 'skip' }));
  await step('job_allow', () =>
    say(h, 'you may apply').then(() =>
      h.tool('job_allow', { job, acts: ['apply'], words: 'you may apply' }),
    ),
  );
  await step('permission.cancel', async () => {
    const { workspaces } = await h.request('state.snapshot', {});
    const holders = workspaces[0]!.sessions.flatMap((one) => [one, ...one.jobs]);
    const [given] = holders.flatMap((one) => one.permissions ?? []);
    await call(h, 'permission.cancel', { id: given!.id });
  });
  for (const name of ['alpha', 'bravo']) {
    if ((await h.agentRow(name))?.status === 'running') await h.handIn(name);
  }
  await step('job.done', () => call(h, 'job.done', { job, summary: 'Done' }));

  await planned(h, 'csv');
  await approve(h, 'csv');
  const second = await jobOf(h, 'alpha');
  for (const name of ['alpha', 'bravo']) await h.handIn(name);
  await step('job_done', async () => {
    await h.tool('job_done', { job: second, summary: 'Done' });
  });
  await say(h, 'start it');
  await step('job_start', () =>
    h.tool('job_start', {
      words: 'start it',
      title: 'Own',
      steps: [
        { id: 's1', title: 'own', kind: 'research', brief: { goal: 'g', why: 'w', done: 'd' } },
      ],
    }),
  );
});

test('an orchestrator whose turn ends with nothing written is shown at rest', async () => {
  const h = await boot();
  await open(h);
  await planned(h, 'ttl');
  await approve(h, 'ttl');
  await jobOf(h, 'alpha');
  const leader = () =>
    h
      .app()
      .desk.state.snapshot!.workspaces[0]!.sessions.flatMap((one) => one.jobs)
      .find((job) => job.leader)?.leader;
  await vi.waitFor(() => expect(leader()?.state).toBe('at rest'), soon);
  const name = leader()!.name!;
  const { id } = (await h.agentRow(name))!;
  await say(h, 'open', name);
  await vi.waitFor(() => expect(leader()?.state).toBe('at work'), soon);
  await quiet(h.app(), 500);
  h.runnerOf(id!).report({ type: 'turn-end', reason: 'done' });
  await vi.waitFor(() => expect(leader()?.state).toBe('at rest'), soon);
  await h.check('a turn that ends with nothing written');
}, 120_000);
