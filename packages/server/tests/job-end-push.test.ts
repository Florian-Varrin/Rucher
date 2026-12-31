import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  soon,
  WORDS,
  boot,
  withRemote,
  allow,
  BOTH,
  held,
  answer,
  done,
  script,
} from './job-end-fixture.ts';

test('a permission to commit and push pushes what job_done commits', async () => {
  const s = await boot();
  const remote = withRemote(s);
  await s.shortJob();
  await allow(s, ['commit', 'push'], BOTH);

  expect(await done(s)).toContain(`pushed to origin/${remote.branch}`);

  expect(remote.sent()).toEqual(['Add alpha']);
  expect(s.ends()).toBe(1);
  expect(await held(s)).toEqual([]);
});

test.each(['kept', 'cancelled'])(
  'a job of one agent, closed by its commit, is pushed under a permission %s',
  async (state) => {
    const s = await boot();
    const remote = withRemote(s);
    const solo = { name: 'solo', task: 't', kind: 'implement', mode: 'cold', mission: 'Do it.' };
    await s.say(`call agent_create ${JSON.stringify(solo)}`);
    await s.atWork('solo');
    const cancel = await allow(s, ['commit', 'push'], BOTH);
    await s.change('solo');
    await s.call('agent_apply', { agents: ['solo'], words: WORDS }, 'main');
    await expect.poll(() => s.agent('solo').status, soon).toBe('test');
    if (state === 'cancelled') await cancel();

    const { kept } = await s.client().request('apply.commit', { session: s.id, agents: ['solo'] });

    expect(s.commits()).toEqual(['Add solo']);
    expect(s.rows('SELECT state FROM jobs')).toEqual([{ state: 'closed' }]);
    expect(remote.sent()).toEqual(state === 'kept' ? ['Add solo'] : []);
    expect(kept ?? []).toHaveLength(state === 'kept' ? 1 : 0);
    expect(await held(s)).toEqual([]);
  },
);

test('a permission cancelled during the push stops it, its job closed by the commit', async () => {
  const s = await boot();
  const remote = withRemote(s);
  const started = join(s.repo, '..', 'pushing');
  script(join(s.repo, '.git', 'hooks', 'pre-push'), `touch ${started}; exec sleep 30`);
  const solo = { name: 'solo', task: 't', kind: 'implement', mode: 'cold', mission: 'Do it.' };
  await s.say(`call agent_create ${JSON.stringify(solo)}`);
  await s.atWork('solo');
  const cancel = await allow(s, ['push'], 'Push until this job is finished');
  await s.change('solo');
  await s.call('agent_apply', { agents: ['solo'], words: WORDS }, 'main');
  await expect.poll(() => s.agent('solo').status, soon).toBe('test');

  const committed = s.client().request('apply.commit', { session: s.id, agents: ['solo'] });
  await expect.poll(() => existsSync(started), soon).toBe(true);
  expect(s.rows('SELECT state FROM jobs')).toEqual([{ state: 'closed' }]);
  await cancel();

  expect((await committed).kept?.join()).toContain('was cancelled while pushing');
  expect(remote.sent()).toEqual([]);
});

test.each([
  ['no permission', undefined],
  ['a permission to commit only', ['commit']],
])('with %s nothing is pushed', async (_, acts) => {
  const s = await boot();
  const remote = withRemote(s);
  await s.shortJob();
  if (acts) await allow(s, acts, 'Commit until this job is finished');

  await s.call('job_done', { job: 1, summary: 'x', commit: true, words: WORDS }, 'main');

  expect(s.commits()).toEqual(['Add alpha']);
  expect(remote.sent()).toEqual([]);
  expect(await held(s)).toEqual([]);
});

test('a refused push asks the user, keeps the commit, and runs on their yes', async () => {
  const s = await boot();
  const remote = withRemote(s);
  await s.shortJob();
  await allow(s, ['commit', 'push'], BOTH);
  remote.refuse();

  expect(await done(s)).toContain('the push to origin/');

  expect(s.commits()).toEqual(['Add alpha']);
  expect(remote.sent()).toEqual([]);
  expect(s.ends()).toBe(1);
  const [first] = await held(s);
  expect(first!.text).toContain('no thanks');
  // Refused again: the question comes back.
  await expect(answer(s, first!.id)).rejects.toThrow('the push to origin/');
  const [second] = await held(s);
  expect(second!.id).not.toBe(first!.id);
  rmSync(remote.hook);
  await answer(s, second!.id);
  await expect.poll(() => remote.sent(), soon).toEqual(['Add alpha']);
  expect(await held(s)).toEqual([]);
});

test.each(['follows none', 'is gone from the remote'])(
  'a branch that %s is not pushed, and none is created',
  async (how) => {
    const s = await boot();
    const remote = withRemote(s);
    if (how === 'follows none') s.git('branch', '--unset-upstream');
    else
      execFileSync('git', ['-C', remote.bare, 'update-ref', '-d', `refs/heads/${remote.branch}`]);
    await s.shortJob();
    await allow(s, ['commit', 'push'], BOTH);

    expect(await done(s)).toContain('committed, not pushed');

    expect(s.commits()).toEqual(['Add alpha']);
    const heads = String(execFileSync('git', ['-C', remote.bare, 'for-each-ref']));
    if (how === 'follows none') expect(remote.sent()).toEqual([]);
    else expect(heads).toBe('');
    expect(await held(s)).toEqual([]);
  },
);

test('a commit of the user not yet pushed is not sent unasked', async () => {
  const s = await boot();
  const remote = withRemote(s);
  writeFileSync(join(s.repo, 'mine.txt'), 'mine\n');
  s.git('add', 'mine.txt');
  s.git('commit', '-q', '-m', 'Mine');
  await s.shortJob();
  await allow(s, ['commit', 'push'], BOTH);

  await done(s);

  expect(remote.sent()).toEqual([]);
  const [item] = await held(s);
  expect(item!.text).toContain('Mine');
  expect(item!.text).not.toContain('Add alpha');
  await answer(s, item!.id);
  await expect.poll(() => remote.sent(), soon).toEqual(['Mine', 'Add alpha']);
});
