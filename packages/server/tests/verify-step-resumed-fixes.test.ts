import { expect, test } from 'vite-plus/test';
import { soon, work, fixing } from './verify-step-fixture.ts';

test.each(work)('its own fixes $state, a resumed job sends its round: $in', async (row) => {
  const s = await fixing('send back s1');
  await expect.poll(() => s.agent('check').status, soon).toBe('apply');
  await s.client().request('job.stop', { session: s.id, job: 1 });
  await row.put(s);
  await s.say('hello');
  expect(s.told('alpha')).toHaveLength(0);
  await s.client().request('job.resume', { session: s.id, job: 1 });
  if (row.in) await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  await s.say('hello');
  expect(s.told('alpha')).toHaveLength(row.in ? 1 : 0);
  expect(s.agent('omega')).toBeUndefined();
});
