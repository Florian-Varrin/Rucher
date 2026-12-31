import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { databasePath } from '@rucher/system';
import { soon, WORDS, implement, research, boot } from './job-end-fixture.ts';

test('no commit is asked of the user when nothing is left to commit', async () => {
  const s = await boot();
  await s.shortJob();
  await s.client().request('apply.commit', { session: s.id });
  await expect.poll(() => s.commits(), soon).toEqual(['Add alpha']);

  const answer = await s.call('job_done', { summary: 'Carts expire', commit: true });

  expect(answer).toContain('Job 1 is done');
  expect((await s.pending()).filter((item) => item.id.startsWith('gesture:'))).toEqual([]);
});

test('words typed to launch an agent are not told to a session that leads the job', async () => {
  const s = await boot();
  await s.shortJob();
  const db = new DatabaseSync(databasePath(s.host.env), { timeout: 5_000 });
  db.exec(
    `UPDATE jobs SET owner = 'session', handover = '{"words":"typed at launch","source":"mission"}'`,
  );
  db.close();

  const answer = await s.call('job_done', { summary: 'x', job: 1 }, 'main');

  expect(answer).toContain('not committed');
  expect(answer).not.toContain('typed at launch');
});

test('applied work ends the job only once said whether it is committed', async () => {
  const s = await boot();
  await s.shortJob();
  const unsaid =
    'Job 1 has applied work not committed (alpha): call job_done with commit: true or false';

  const quoted = await s.call('job_done', { summary: 'Carts expire' });
  expect(quoted).toContain(`${unsaid}; the job's words: "${WORDS}".`);
  expect(quoted).not.toContain('is not done');
  const db = new DatabaseSync(databasePath(s.host.env), { timeout: 5_000 });
  db.exec('UPDATE jobs SET handover = NULL');
  db.close();
  await expect(s.client().request('job.done', { session: s.id, job: 1 })).rejects.toMatchObject({
    message: `${unsaid}.`,
  });
  expect(s.ends()).toBe(0);

  const answer = await s.call('job_done', { summary: 'Carts expire', commit: false });

  expect(answer).toContain('applied, not committed: alpha');
  expect(s.commits()).toEqual([]);
  expect(s.agent('alpha').status).toBe('test');
  expect(s.agent('bravo').status).toBe('closed');
  expect(await s.failedLines()).toEqual([]);
});

test('a plan that delivers a commit counts as commit true', async () => {
  const s = await boot();
  await s.shortJob({ deliver: 'commit' });

  const answer = await s.call('job_done', { summary: 'Carts expire', words: WORDS });

  expect(answer).toContain('Job 1 is done · Carts expire');
  expect(answer).not.toContain('commit: false');
  expect(s.commits()).toEqual(['Add alpha']);
});

test('the user ending such a job without saying commits it', async () => {
  const s = await boot();
  await s.shortJob({ deliver: 'commit' });

  await s.client().request('job.done', { session: s.id, job: 1 });

  expect(s.commits()).toEqual(['Add alpha']);
  expect(s.ends()).toBe(1);
});

test('a plan that commits only some of the work asks which', async () => {
  const s = await boot();
  await s.start([{ ...implement('s1', 'alpha'), deliver: 'commit' }, implement('s2', 'bravo')]);
  await s.change('alpha');
  await s.change('bravo');
  await s.applied('alpha', 'bravo');
  const unsaid =
    'Job 1 has applied work not committed, which the plan commits for alpha and only applies for ' +
    `bravo: call job_done with commit: true or false; the job's words: "${WORDS}".`;

  expect(await s.call('job_done', { summary: 'Carts expire', words: WORDS })).toContain(unsaid);
  await expect(s.client().request('job.done', { session: s.id, job: 1 })).rejects.toMatchObject({
    message: unsaid,
  });
  expect(s.commits()).toEqual([]);
  expect(s.ends()).toBe(0);

  await s.call('job_done', { summary: 'Carts expire', commit: true, words: WORDS });

  expect(s.commits()).toEqual(['Add alpha', 'Add bravo']);
});

test('commit false against a plan that delivers a commit is told in the summary', async () => {
  const s = await boot();
  await s.shortJob({ deliver: 'commit' });

  const answer = await s.call('job_done', { summary: 'Carts expire', commit: false });

  expect(answer).toContain(
    'Job 1 is done · Carts expire · commit: false given though the plan delivers a commit: alpha',
  );
  expect(s.commits()).toEqual([]);
  const again = await s.client().request('job.done', { session: s.id, job: 1 });
  expect(again.summary).toContain('commit: false given');
  expect(s.commits()).toEqual([]);
});

test('a red check at the end leaves the job open', async () => {
  const s = await boot({ apply: { check: 'test ! -e red' } });
  await s.shortJob();
  writeFileSync(join(s.repo, 'red'), 'x\n');

  for (const commit of [false, true]) {
    const answer = await s.call('job_done', {
      summary: 'Carts expire',
      commit,
      ...(commit ? { words: WORDS } : {}),
    });
    expect(answer).toContain('is not done');
    expect(answer).toContain('apply.check');
  }
  expect(s.commits()).toEqual([]);
  expect(s.ends()).toBe(0);
  expect(s.lead().status).not.toBe('closed');

  rmSync(join(s.repo, 'red'));
  await s.call('job_done', { summary: 'Carts expire', commit: true, words: WORDS });
  expect(s.commits()).toEqual(['Add alpha']);
});

test('a hook that refuses the commit leaves the job open, with no commit', async () => {
  const s = await boot();
  await s.shortJob();
  const hook = join(s.repo, '.git', 'hooks', 'pre-commit');
  writeFileSync(hook, '#!/bin/sh\necho no commit today\nexit 1\n');
  chmodSync(hook, 0o755);

  const answer = await s.call('job_done', { summary: 'x', commit: true, words: WORDS });

  expect(answer).toContain('is not done');
  expect(answer).toContain('no commit today');
  expect(s.commits()).toEqual([]);
  expect(s.ends()).toBe(0);
  expect(existsSync(join(s.repo, 'alpha.txt'))).toBe(true);
  rmSync(hook);
  await s.call('job_done', { summary: 'x', commit: true, words: WORDS });
  expect(s.commits()).toEqual(['Add alpha']);
});

test('the user ends a job with a skipped step, named, and two calls at once give one end', async () => {
  const s = await boot();
  await s.start([implement('s1', 'alpha'), research('s2', 'bravo', ['s1'])]);
  await s.change('alpha');
  await s.client().request('job.step', { session: s.id, job: 1, step: 's2', action: 'skip' });
  const end = () =>
    s.client().request('job.done', { session: s.id, job: 1, summary: 'Half', commit: true });
  await expect(end()).rejects.toMatchObject({
    message: expect.stringContaining('alpha is not applied.'),
  });
  await s.client().request('apply.enqueue', { session: s.id, agents: ['alpha'] });
  await expect.poll(() => s.agent('alpha').status, soon).toBe('test');

  const both = await Promise.all([end(), end()]);

  expect(both.map((done) => done.summary)).toEqual(['Half · skipped: s2', 'Half · skipped: s2']);
  expect(s.commits()).toEqual(['Add alpha']);
  expect(s.ends()).toBe(1);
  await expect.poll(() => s.notices.length, soon).toBe(1);
  expect(await s.failedLines()).toEqual([]);
});
