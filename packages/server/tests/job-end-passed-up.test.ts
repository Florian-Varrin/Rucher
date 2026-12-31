import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { soon, implement, research, boot } from './job-end-fixture.ts';

test("an end refused over another job's uncommitted work has its commit made after that one", async () => {
  const s = await boot();
  await s.shortJob();
  await s.start([implement('s1', 'gamma'), research('s2', 'delta', ['s1'])], 'Tags');
  await s.change('gamma');
  await s.applied('gamma');
  await s.atWork('delta');
  await s.handIn('delta');
  const hook = join(s.repo, '.git', 'hooks', 'pre-commit');
  writeFileSync(
    hook,
    '#!/bin/sh\nif [ -e alpha.txt ] && ! git cat-file -e :alpha.txt; then echo gamma needs alpha; exit 1; fi\n',
  );
  chmodSync(hook, 0o755);

  const allowed = 'Commit each agent when applying.';
  await s.say(allowed);
  await s.call('job_allow', { job: 2, acts: ['commit'], words: allowed }, 'main');

  const answer = await s.call('job_done', { summary: 'Tags', commit: true, words: allowed });
  expect(answer).toContain('waits for alpha');
  expect(answer).toContain('gamma needs alpha');
  expect(s.commits()).toEqual([]);

  await s.client().request('job.done', { session: s.id, job: 1, commit: true });

  await expect.poll(() => s.commits(), soon).toEqual(['Add alpha', 'Add gamma']);
});

test('a commit the orchestrator passes up under a permission wakes the session with it', async () => {
  const s = await boot();
  await s.shortJob();
  const words = 'Commit each agent when applying.';
  await s.say(words);
  await s.call('job_allow', { job: 1, acts: ['commit'], words }, 'main');

  const said = await s.call('agent_update', { name: 'alpha', pass_up: 'the hook refuses' });

  expect(said).toContain('left to the session');
  await expect
    .poll(
      () =>
        s
          .main()
          .sent.map((input) => input.text)
          .join('\n'),
      soon,
    )
    .toContain('leaves the commit of alpha to you: the hook refuses');
  // The session's turn ends without the commit: only then is it the user's.
  await expect
    .poll(async () => (await s.pending()).find((one) => one.agent === 'alpha')?.expected, soon)
    .toEqual({ who: 'human', why: 'the session did not decide' });
  const { repos } = await s.client().request('apply.status', { session: s.id });
  expect(repos[0]!.stack).toMatchObject([{ agent: 'alpha' }]);
  expect(repos[0]!.stack[0]).not.toHaveProperty('onItsOwn');
});

test('a commit left to a session in a turn is not the user’s before the session reads it', async () => {
  const s = await boot();
  await s.shortJob();
  const words = 'Commit each agent when applying.';
  await s.say(words);
  await s.call('job_allow', { job: 1, acts: ['commit'], words }, 'main');
  await s.say('open');

  await s.call('agent_update', { name: 'alpha', pass_up: 'the hook refuses' });
  await s.client().request('chat.interrupt', { session: s.id, target: { to: 'main' } });

  const item = (await s.pending()).find((one) => one.agent === 'alpha');
  expect(item?.expected?.who).toBe('owner');
});

test('a permission quoted to job_done and cancelled while it waits commits nothing', async () => {
  const s = await boot();
  await s.shortJob();
  await s.start([implement('s1', 'gamma'), research('s2', 'delta', ['s1'])], 'Tags');
  await s.change('gamma');
  await s.applied('gamma');
  await s.atWork('delta');
  await s.handIn('delta');
  const hook = join(s.repo, '.git', 'hooks', 'pre-commit');
  writeFileSync(
    hook,
    '#!/bin/sh\nif [ -e alpha.txt ] && ! git cat-file -e :alpha.txt; then exit 1; fi\n',
  );
  chmodSync(hook, 0o755);
  const words = 'Commit each agent when applying.';
  await s.say(words);
  await s.call('job_allow', { job: 2, acts: ['commit'], words }, 'main');
  await s.call('job_done', { summary: 'Tags', commit: true, words });
  const state = await s.client().request('state.snapshot', {});
  const permission = state.workspaces
    .flatMap((workspace) => workspace.sessions)[0]!
    .jobs.flatMap((job) => job.permissions ?? [])[0]!;
  await s.client().request('permission.cancel', { session: s.id, id: permission.id });

  await s.client().request('job.done', { session: s.id, job: 1, commit: true });

  // Long enough for the server to have retried it.
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  expect(s.commits()).toEqual(['Add alpha']);
});
