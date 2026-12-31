import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { rucherPaths } from '@rucher/system';
import { soon, WORDS, implement, boot, offerOf } from './job-end-fixture.ts';

test('a held commit of the job goes with its end', async () => {
  const s = await boot();
  await s.shortJob();
  await s.call('job_done', { summary: 'x', commit: true });
  const held = async () => (await s.pending()).filter((item) => item.id.startsWith('gesture:'));
  expect(await held()).toHaveLength(1);

  await s.call('job_done', { summary: 'x', commit: false });

  expect(await held()).toEqual([]);
});

test('a held commit of the job goes when the work it was about changes', async () => {
  const s = await boot();
  await s.shortJob();
  await s.call('job_done', { summary: 'x', commit: true });
  const held = async () => (await s.pending()).filter((item) => item.id.startsWith('gesture:'));
  expect(await held()).toHaveLength(1);

  await s.call('agent_modify', { name: 'alpha', text: 'more' }, 'main');
  await s.change('alpha', 'reworked');
  await s.client().request('apply.enqueue', { session: s.id, agents: ['alpha'] });
  await expect.poll(() => s.agent('alpha').status, soon).toBe('test');

  await expect.poll(held, soon).toEqual([]);
  expect(s.commits()).toEqual([]);
});

test('a commit after an end without one corrects what the end said', async () => {
  const s = await boot();
  await s.shortJob();
  await s.call('job_done', { summary: 'x', commit: false });

  const answer = await s.call(
    'job_done',
    { job: 1, summary: 'y', commit: true, words: WORDS },
    'main',
  );

  expect(answer).toContain('Job 1 is done already · x\nCommitted now: alpha');
  expect(s.commits()).toEqual(['Add alpha']);
  expect(s.rows('SELECT summary FROM jobs')).toEqual([{ summary: 'x' }]);
  expect(s.ends()).toBe(1);
  await expect.poll(() => s.notices.length, soon).toBe(1);
});

test('two ends at once that ask different things both have their turn', async () => {
  const check = 'touch ../started; while [ ! -f ../go ]; do sleep 0.1; done';
  const s = await boot({ apply: { check } });
  const [started, go] = [join(s.repo, '..', 'started'), join(s.repo, '..', 'go')];
  writeFileSync(go, '');
  await s.shortJob();
  rmSync(go);
  rmSync(started, { force: true });
  // An edit since the apply: the check has to run again.
  writeFileSync(join(s.repo, 'README.md'), 'edited\n');
  const end = (commit: boolean) =>
    s.client().request('job.done', { session: s.id, job: 1, summary: 'x', commit });

  const first = end(false);
  await expect.poll(() => existsSync(started), soon).toBe(true);
  const second = end(true);
  // Answered after the end sent before it was read.
  await s.pending();
  writeFileSync(go, '');
  const [kept, committed] = await Promise.all([first, second]);

  expect(kept.summary).toBe('x · applied, not committed: alpha');
  expect(committed.summary).toBe('x');
  expect(s.commits()).toEqual(['Add alpha']);
  expect(s.ends()).toBe(1);
});

test('the orchestrator is told again once a rework is finished', async () => {
  const s = await boot();
  await s.shortJob();
  const told = () =>
    s.sent(s.lead().name).filter((text) => text.includes('every step of job 1 is finished')).length;
  await expect.poll(told, soon).toBe(1);

  await s.call('agent_modify', { name: 'alpha', text: 'more' });
  await s.change('alpha', 'again');
  await s.client().request('apply.enqueue', { session: s.id, agents: ['alpha'] });

  await expect.poll(told, soon).toBe(2);
});

test('a verify that holds the end names its findings and the way out', async () => {
  const s = await boot();
  // The built-in Verify, not the research one of this host.
  rmSync(join(rucherPaths(s.host.env).config, 'kinds', 'verify.md'));
  await s.start([
    implement('s1', 'alpha'),
    { ...implement('s2', 'victor'), kind: 'verify', deps: ['s1'] },
  ]);
  await s.change('alpha');
  await s.applied('alpha');
  await s.atWork('victor');
  await s.handIn('victor', { findings: [{ severity: 'to_fix', text: 'more' }] });
  await s.call('review_decide', { name: 'victor', decisions: [{ n: 1, decision: 'sent' }] });

  expect(await s.call('job_done', { summary: 'x', commit: false })).toContain(
    'The verify of victor has not passed, held by finding 1: once dealt with, mark it fixed or ignored with review_decide and override.',
  );

  // What no status says: the offer's stamp follows the points themselves.
  const stamp = async () => (await offerOf(s))!.stamp;
  const held = await stamp();
  await s.call('review_decide', {
    name: 'victor',
    decisions: [{ n: 1, decision: 'fixed' }],
    override: true,
  });
  expect(await stamp()).not.toBe(held);
});

test('the summary tells what a commit left open', async () => {
  const s = await boot();
  await s.shortJob();
  writeFileSync(join(s.agent('alpha').isolated_space, 'more.txt'), 'later\n');

  const done = await s.client().request('job.done', { session: s.id, job: 1, commit: true });

  expect(done.summary).toContain('alpha: kept, as its worktree holds more than what was committed');
});
