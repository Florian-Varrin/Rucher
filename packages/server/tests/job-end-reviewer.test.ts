import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { soon, WORDS, implement, research, review, boot } from './job-end-fixture.ts';

test.each(['job_done', 'apply.commit'])(
  '%s leaves the work of a dropped agent whose name a second job reused',
  async (way) => {
    const s = await boot();
    await s.shortJob();
    await s.call('agent_drop', { name: 'alpha', reason: 'no' }, 'main');
    await s.start([implement('s1', 'alpha'), research('s2', 'zulu', ['s1'])], 'Second');
    await expect
      .poll(() => s.rows("SELECT 1 FROM agents WHERE name = 'alpha'").length, soon)
      .toBe(2);
    await s.atWork('alpha');
    writeFileSync(join(s.agent('alpha').isolated_space, 'second.txt'), 'x\n');
    await s.handIn('alpha');
    await s.applied('alpha');
    await s.atWork('zulu');
    await s.handIn('zulu');

    if (way === 'job_done') {
      await s.call('job_done', { summary: 'second', commit: true, words: WORDS });
    } else await s.client().request('apply.commit', { session: s.id, agents: ['alpha'] });

    expect(s.commits()).toEqual(['Add alpha']);
    expect(s.git('show', '--name-only', '--format=', 'HEAD')).toBe('second.txt');
    expect(s.git('status', '--short')).toContain('alpha.txt');
  },
);

const closing = (s: Awaited<ReturnType<typeof boot>>) =>
  s.call('agent_drop', { name: 'charlie', reason: 'clean' });

const HELD = 'Waiting on the user, not done: close charlie';

// One step to change and its reviewer, which the scheduler starts on the first hand-in.
async function looped() {
  const s = await boot();
  await s.start([implement('s1', 'alpha'), review('s2', 'charlie', 's1')]);
  await s.change('alpha');
  await s.atWork('charlie');
  return s;
}

const rework = async (s: Awaited<ReturnType<typeof boot>>, text: string) => {
  await s.call('agent_modify', { name: 'alpha', text });
  await s.change('alpha', text);
};

test('a clean review of the rework closes the reviewer without the user', async () => {
  const s = await looped();
  await s.handIn('charlie', { findings: [{ severity: 'to_fix', text: 'more' }] });
  await s.call('review_decide', { name: 'charlie', decisions: [{ n: 1, decision: 'sent' }] });
  await s.change('alpha', 'reworked');
  await s.call('agent_modify', { name: 'charlie', text: 'check' });
  await s.atWork('charlie');
  await s.handIn('charlie');

  expect(await closing(s)).not.toContain(HELD);
  expect(s.agent('charlie').status).toBe('closed');
});

test('a target taken up again before the review is settled keeps its reviewer open', async () => {
  const s = await looped();
  await s.handIn('charlie', { findings: [{ severity: 'to_fix', text: 'more' }] });
  await s.call('agent_modify', { name: 'alpha', text: 'more' });
  await s.atWork('alpha');
  await s.call('review_decide', { name: 'charlie', decisions: [{ n: 1, decision: 'dismissed' }] });

  expect(await closing(s)).toContain(HELD);
  await s.change('alpha', 'never reviewed');
  expect(await closing(s)).toContain(HELD);
  expect(s.agent('charlie').status).toBe('review');
});

test('a rework handed in during the review the scheduler started is not seen by it', async () => {
  const s = await looped();
  await rework(s, 'under its feet');
  // A message to the review under way starts no other.
  await s.call('agent_modify', { name: 'charlie', text: 'hurry' });
  await s.handIn('charlie');

  expect(await closing(s)).toContain(HELD);
  expect(s.agent('charlie').status).toBe('review');
});

test('a rework handed in during a review started by agent_modify is not seen by it', async () => {
  const s = await looped();
  await s.handIn('charlie', { findings: [{ severity: 'to_fix', text: 'more' }] });
  await s.call('review_decide', { name: 'charlie', decisions: [{ n: 1, decision: 'sent' }] });
  await s.change('alpha', 'reworked');
  await s.call('agent_modify', { name: 'charlie', text: 'again' });
  await s.atWork('charlie');
  await rework(s, 'under its feet');
  await s.call('agent_modify', { name: 'charlie', text: 'hurry' });
  await s.handIn('charlie');

  expect(await closing(s)).toContain(HELD);
  expect(s.agent('charlie').status).toBe('review');
});

test('work marked applied by hand is not passed over', async () => {
  const s = await boot();
  await s.start([implement('s1', 'alpha'), research('s2', 'bravo', [])]);
  await s.change('alpha');
  await s.atWork('bravo');
  await s.handIn('bravo');
  await s.call('agent_step', { name: 'alpha', step: 'applied' }, 'main');
  await expect.poll(() => s.agent('alpha').status, soon).toBe('test');

  expect(await s.call('job_done', { summary: 'x' })).toContain('not committed (alpha)');
  expect(await s.call('job_done', { summary: 'x', commit: true, words: WORDS })).toContain(
    'alpha was marked applied by hand',
  );
  expect(s.ends()).toBe(0);
  expect(await s.call('job_done', { summary: 'x', commit: false })).toContain(
    'x · applied, not committed: alpha',
  );
});
