import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  soon,
  boot,
  withRemote,
  allow,
  BOTH,
  held,
  answer,
  done,
  recommended,
} from './job-end-fixture.ts';

test('a permission to push cancelled while the check runs commits and does not push', async () => {
  const check = 'touch ../started; while [ ! -f ../go ]; do sleep 0.1; done';
  const s = await boot({ apply: { check } });
  const [started, go] = [join(s.repo, '..', 'started'), join(s.repo, '..', 'go')];
  writeFileSync(go, '');
  const remote = withRemote(s);
  await s.shortJob();
  await allow(s, ['commit'], 'Commit until this job is finished');
  const cancel = await allow(s, ['push'], 'Push until this job is finished');
  rmSync(go);
  rmSync(started, { force: true });
  writeFileSync(join(s.repo, 'README.md'), 'edited\n');

  const ended = done(s);
  await expect.poll(() => existsSync(started), soon).toBe(true);
  await cancel();
  writeFileSync(go, '');
  await ended;

  expect(s.commits()).toEqual(['Add alpha']);
  expect(remote.sent()).toEqual([]);
  expect(await held(s)).toEqual([]);
});

test('a remote that moved on is left as it is, and the user is asked', async () => {
  const s = await boot();
  const remote = withRemote(s);
  const other = join(s.repo, '..', 'other');
  execFileSync('git', ['clone', '-q', '-b', remote.branch, remote.bare, other]);
  const theirs = ['-C', other, '-c', 'user.name=o', '-c', 'user.email=o@o'];
  execFileSync('git', [...theirs, 'commit', '-q', '--allow-empty', '-m', 'Theirs']);
  execFileSync('git', [...theirs, 'push', '-q']);
  await s.shortJob();
  await allow(s, ['commit', 'push'], BOTH);

  expect(await done(s)).toContain('pull them first');

  expect(remote.sent()).toEqual(['Theirs']);
  const [item] = await held(s);
  await expect(answer(s, item!.id)).rejects.toThrow('pull them first');
  await answer(s, (await held(s))[0]!.id, 'gesture:refuse');
  expect(await held(s)).toEqual([]);
  expect(remote.sent()).toEqual(['Theirs']);
});

test.each(['another name', 'pushRemote', 'pushDefault'])(
  'where git push would not go on its own, as with %s, the user is asked first',
  async (how) => {
    const s = await boot();
    const remote = withRemote(s);
    const to = `origin/${remote.branch}`;
    if (how === 'another name') s.git('checkout', '-q', '-b', 'feature', '--track', to);
    else {
      const other = join(s.repo, '..', 'other.git');
      execFileSync('git', ['init', '-q', '--bare', other]);
      s.git('remote', 'add', 'fork', other);
      s.git(
        'config',
        how === 'pushRemote' ? `branch.${remote.branch}.pushRemote` : 'remote.pushDefault',
        'fork',
      );
    }
    await s.shortJob();
    await allow(s, ['commit', 'push'], BOTH);

    expect(await done(s)).toContain(`Push to ${to}?`);

    expect(remote.sent()).toEqual([]);
    const [item] = await held(s);
    expect(recommended(item!)).toBe(false);
    await answer(s, item!.id);
    await expect.poll(() => remote.sent(), soon).toEqual(['Add alpha']);
  },
);
