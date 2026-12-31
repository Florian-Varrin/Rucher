import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  soon,
  WORDS,
  implement,
  research,
  review,
  boot,
  offerOf,
  permit,
} from './job-end-fixture.ts';

test('a job of five steps in three waves with two loops ends on its commits', async () => {
  const s = await boot();
  await s.start([
    implement('s1', 'alpha'),
    implement('s2', 'bravo'),
    review('s3', 'charlie', 's1'),
    review('s4', 'delta', 's2'),
    research('s5', 'echo', ['s3', 's4']),
  ]);
  await s.change('alpha');
  await s.change('bravo');
  for (const [reviewer, target] of [
    ['charlie', 'alpha'],
    ['delta', 'bravo'],
  ] as const) {
    await s.atWork(reviewer);
    await s.handIn(reviewer, { findings: [{ severity: 'to_fix', text: 'more' }] });
    const early = await s.call('job_done', { summary: 'too soon' });
    expect(early).toContain('is not done');
    expect(early).toContain('Step s5 has not started.');
    await s.call('review_decide', { name: reviewer, decisions: [{ n: 1, decision: 'sent' }] });
    await s.change(target, `${target} again`);
    await s.call('agent_modify', { name: reviewer, text: 'check' });
    await s.atWork(reviewer);
    await s.handIn(reviewer);
    await s.call('agent_drop', { name: reviewer, reason: 'clean' });
  }
  await s.applied('alpha', 'bravo');
  await s.atWork('echo');
  await s.handIn('echo');

  await expect
    .poll(() => s.sent(s.lead().name).join('\n'), soon)
    .toContain('every step of job 1 is finished');
  expect(s.commits()).toEqual([]);
  const answer = await s.call('job_done', {
    summary: 'Carts expire',
    commit: true,
    words: WORDS,
  });

  expect(answer).toContain('Job 1 is done · Carts expire');
  expect(s.commits()).toEqual(['Add alpha', 'Add bravo']);
  // The implement steps are committed: they stay as applied.
  expect(s.stepStates()).toEqual(['applied', 'applied', 'done', 'done', 'done']);
  expect(s.ends()).toBe(1);
  expect(s.rows('SELECT state, summary, owner FROM jobs')).toEqual([
    { state: 'closed', summary: 'Carts expire', owner: 'session' },
  ]);
  expect(s.lead().status).toBe('closed');
  await expect.poll(() => s.runnersOf(s.lead().name).at(-1)!.closed, soon).toBe(true);
  await expect.poll(() => s.notices.map((notice) => notice.body), soon).toEqual(['job 1 "Carts"']);
  expect(await s.failedLines()).toEqual([]);
  await s.say('how did it go');
  await expect
    .poll(
      () =>
        s
          .main()
          .sent.map((input) => input.text)
          .join('\n'),
      soon,
    )
    .toContain('job 1 "Carts" done · Carts expire');

  // Said again, after a restart too: one end and one commit each.
  await s.restart();
  const again = await s.client().request('job.done', { session: s.id, job: 1, commit: true });
  expect(again.summary).toBe('Carts expire');
  expect(s.ends()).toBe(1);
  expect(s.commits()).toEqual(['Add alpha', 'Add bravo']);
});

test('without words the commit waits for the user', async () => {
  const s = await boot();
  await s.shortJob();

  const answer = await s.call('job_done', { summary: 'Carts expire', commit: true });

  expect(answer).toContain('Waiting on the user, not done: commit job 1');
  expect(s.commits()).toEqual([]);
  expect(s.ends()).toBe(0);
  const item = (await s.pending()).find((entry) => entry.id.startsWith('gesture:'))!;
  await s
    .client()
    .request('pending.reply', { session: s.id, item: item.id, option: 'gesture:run' });
  await expect.poll(() => s.ends(), soon).toBe(1);
  expect(s.commits()).toEqual(['Add alpha']);
});

test.each(['held', 'cancelled', 'ended'] as const)(
  'a permission to commit lets job_done commit on its own, while it is %s',
  async (state) => {
    const s = await boot();
    await s.shortJob();
    const cancel = await permit(s);
    if (state === 'cancelled') await cancel();
    if (state === 'ended') await s.call('job_done', { summary: 'x', commit: false });

    const by = state === 'ended' ? 'main' : 'lead';
    const answer = await s.call('job_done', { job: 1, summary: 'Carts expire' }, by);

    expect(s.commits()).toEqual(state === 'held' ? ['Add alpha'] : []);
    expect(s.ends()).toBe(state === 'cancelled' ? 0 : 1);
    if (state === 'cancelled') {
      expect(answer).toContain('call job_done with commit');
      const asked = await s.call('job_done', { summary: 'Carts expire', commit: true });
      expect(asked).toContain('Waiting on the user');
    }
    expect(s.commits()).toEqual(state === 'held' ? ['Add alpha'] : []);
  },
);

test('a permission cancelled while the check runs commits nothing and holds the commit', async () => {
  // It runs in the repo, and waits there to be let go.
  const check = 'touch ../started; while [ ! -f ../go ]; do sleep 0.1; done';
  const s = await boot({ apply: { check } });
  const [started, go] = [join(s.repo, '..', 'started'), join(s.repo, '..', 'go')];
  writeFileSync(go, '');
  await s.shortJob();
  const cancel = await permit(s);
  rmSync(go);
  rmSync(started, { force: true });
  // An edit since the apply: the check has to run again.
  writeFileSync(join(s.repo, 'README.md'), 'edited\n');

  const answer = s.call('job_done', { summary: 'Carts expire' });
  await expect.poll(() => existsSync(started), soon).toBe(true);
  await cancel();
  writeFileSync(go, '');

  expect(await answer).toContain('cancelled meanwhile');
  expect(s.commits()).toEqual([]);
  expect(s.ends()).toBe(0);
  expect((await s.pending()).map((item) => item.id)).toContainEqual(
    expect.stringMatching(/^gesture:/),
  );
});

test('an offer read before a permission to commit does not commit with its stamp', async () => {
  const s = await boot();
  await s.shortJob();
  const { stamp } = (await offerOf(s))!;
  await permit(s);

  await expect(
    s.client().request('job.done', { session: s.id, job: 1, stamp }),
  ).rejects.toMatchObject({ data: { ask: {} } });

  expect(s.commits()).toEqual([]);
});
