import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  soon,
  boot,
  offerOf,
  child,
  withRemote,
  allow,
  BOTH,
  held,
  answer,
  done,
  script,
  recommended,
} from './job-end-fixture.ts';

test('the offer says an end is under way, to any client, and clients are told', async () => {
  const s = await boot();
  await s.shortJob();
  const hook = join(s.repo, '.git', 'hooks', 'pre-commit');
  writeFileSync(
    hook,
    '#!/bin/sh\nwhile [ -d .git ] && [ ! -f ../go ]; do sleep 0.1; done\nexit 1\n',
  );
  chmodSync(hook, 0o755);
  let told = 0;
  s.client().on('pending.changed', () => void told++);

  const ending = s.client().request('job.done', { session: s.id, job: 1, commit: true });
  const refusedEnd = expect(ending).rejects.toMatchObject({ data: { missing: expect.any(Array) } });
  await expect.poll(() => offerOf(s), soon).toMatchObject({ underWay: true, busy: 'Committing…' });
  const before = told;
  writeFileSync(join(s.repo, '..', 'go'), '');
  await refusedEnd;

  expect((await offerOf(s))!.underWay).toBeUndefined();
  await expect.poll(() => told, soon).toBeGreaterThan(before);
});

test("the user's Commit is pushed under a permission to push", async () => {
  const s = await boot();
  const remote = withRemote(s);
  await s.shortJob();
  await allow(s, ['push'], 'Push until this job is finished');

  const { kept } = await s.client().request('apply.commit', { session: s.id, agents: ['alpha'] });

  expect(kept).toContainEqual(expect.stringContaining('pushed to origin/'));
  expect(remote.sent()).toEqual(['Add alpha']);
});

test.each(['ls-remote', 'the pre-push hook'])(
  'a permission to push cancelled during %s stops the push',
  async (during) => {
    const s = await boot();
    const remote = withRemote(s);
    const started = join(s.repo, '..', 'started');
    const slow = `touch ${started}; exec sleep 30`;
    if (during === 'ls-remote') {
      s.git('remote', 'set-url', 'origin', `ssh://nowhere${remote.bare}`);
      s.git('config', 'core.sshCommand', script(join(s.repo, '..', 'ssh'), slow));
      s.git('config', 'ssh.variant', 'simple');
    } else script(join(s.repo, '.git', 'hooks', 'pre-push'), slow);
    await s.shortJob();
    await allow(s, ['commit'], 'Commit until this job is finished');
    const cancel = await allow(s, ['push'], 'Push until this job is finished');

    const ended = done(s);
    await expect.poll(() => existsSync(started), soon).toBe(true);
    await cancel();
    const answered = await ended;

    expect(answered).toContain('Job 1 is done');
    expect(answered.includes('was cancelled while pushing')).toBe(during !== 'ls-remote');
    expect(remote.sent()).toEqual([]);
    expect(await held(s)).toEqual([]);
  },
);

test('a server stopped while pushing asks once it is back, and pushes nothing alone', async () => {
  const s = await boot();
  const remote = withRemote(s);
  const started = join(s.repo, '..', 'started');
  const hook = script(join(s.repo, '.git', 'hooks', 'pre-push'), `touch ${started}; exec sleep 30`);
  await s.shortJob();
  await allow(s, ['commit', 'push'], BOTH);

  const ended = s
    .client()
    .request('job.done', { session: s.id, job: 1 })
    .catch(() => undefined);
  await expect.poll(() => existsSync(started), soon).toBe(true);
  await s.restart();
  await ended;
  rmSync(hook);

  const items = await held(s);
  expect(items).toHaveLength(1);
  expect(items[0]!.text).toContain(`Push to origin/${remote.branch}?`);
  expect(recommended(items[0]!)).toBe(true);
  expect(remote.sent()).toEqual([]);
  await answer(s, items[0]!.id);
  await expect.poll(() => remote.sent(), soon).toEqual(['Add alpha']);
  expect(await held(s)).toEqual([]);
});

test('a server killed between the commit and the push asks, and pushes nothing alone', async () => {
  const s = await boot();
  const remote = withRemote(s);
  await s.shortJob();
  await allow(s, ['commit', 'push'], BOTH);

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
        'made',
        join(s.host.root, 'pid'),
      ],
      { env: { ...process.env, ...s.host.env }, encoding: 'utf8', timeout: 40_000 },
    );
    expect([run.signal, run.stderr]).toEqual(['SIGKILL', expect.anything()]);
  });
  await s.connect();
  await s.client().request('session.resume', { session: s.id });

  await expect.poll(async () => (await held(s)).length, soon).toBe(1);
  expect(s.commits()).toEqual(['Add alpha']);
  expect(remote.sent()).toEqual([]);
  const [item] = await held(s);
  await answer(s, item!.id);
  await expect.poll(() => remote.sent(), soon).toEqual(['Add alpha']);
});
