import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { rucherPaths } from '@rucher/system';
import { soon, implement, boot, permit, declinedWork } from './job-end-fixture.ts';

test.each(['stays auto'])(
  'work declined at the end of its job is not committed later, when the setting %s',
  declinedWork,
);

test('applied work says it commits by itself while a permission to commit covers it', async () => {
  const s = await boot();
  await s.shortJob();
  let heard: string | undefined;
  s.client().on('apply.changed', ({ repo }) => (heard = repo.stack[0]?.onItsOwn));
  const read = async () => {
    const { repos } = await s.client().request('apply.status', { session: s.id });
    return repos[0]!.stack[0]!.onItsOwn;
  };
  expect(await read()).toBeUndefined();

  const cancel = await permit(s);

  await expect.poll(() => heard, soon).toBe('once lead-1 has checked it');
  expect(await read()).toBe(heard);

  await cancel();

  await expect.poll(() => heard, soon).toBeUndefined();
  expect(await read()).toBeUndefined();
});

test('a verify that sets a status of Rucher while it works does not let the job end', async () => {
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
  const replies: string[] = [];
  s.client().on('chat.message', (message) => {
    if (message.agent === 'victor' && message.role === 'assistant') replies.push(message.text);
  });
  for (const status of ['test', 'apply', 'review']) {
    const before = replies.length;
    await s.say(`call agent_update ${JSON.stringify({ name: 'victor', status })}`, 'victor');
    await expect.poll(() => replies.length, soon).toBeGreaterThan(before);
    expect(replies.at(-1)).toContain(`Rucher sets ${status} itself: keep running`);
  }

  expect(s.agent('victor').status).toBe('running');
  expect(s.stepStates()).toEqual(['applied', 'running']);
  await s.call('job_done', { summary: 'x', commit: false });
  expect(s.ends()).toBe(0);
});
