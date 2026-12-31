import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  soon,
  implement,
  verify,
  big,
  verified,
  heldSteps,
  decide,
  found,
  sentBack,
  spawned,
  items,
  drop,
  launches,
} from './verify-step-fixture.ts';

test('an agent for a finding is created once the fixes of the verify are applied', async () => {
  const s = await verified(heldSteps, ['alpha'], launches);
  writeFileSync(join(s.agent('check').isolated_space, 'small.txt'), 'small\n');
  await found(s, 'implement');
  const reply = await decide(s, 'spawned', { agent: 'mender', kind: 'implement' });
  expect(reply).toContain('The Verify waits for finding 1.');
  expect(s.agent('mender')).toBeUndefined();
  await expect.poll(() => s.agent('check').status, soon).toBe('apply');
  await s.applied('check');
  await s.atWork('mender');
  expect(existsSync(join(s.agent('mender').isolated_space, 'small.txt'))).toBe(true);
});

test('a finding that names no implement is offered one way back per implement', async () => {
  const s = await verified(
    [implement('s1', 'alpha'), implement('s2', 'bravo'), verify('v', ['s1', 's2'])],
    ['alpha', 'bravo'],
  );
  await found(s, 'send back');
  const item = (await s.pending()).find((one) => one.type === 'finding')!;
  expect(item.options.map((one) => one.id)).toEqual(
    expect.arrayContaining(['route:send back s1', 'route:send back s2']),
  );
  await s.client().request('pending.reply', {
    session: s.id,
    item: item.id,
    option: 'route:send back s2',
  });
  await expect.poll(() => s.told('bravo').length, soon).toBe(1);
  expect(s.told('alpha')).toHaveLength(0);
});

test('a stopped job sends its round once it is resumed', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  writeFileSync(join(s.agent('check').isolated_space, 'small.txt'), 'small\n');
  await found(s, 'send back s1');
  await expect.poll(() => s.agent('check').status, soon).toBe('apply');
  await s.client().request('job.stop', { session: s.id, job: 1 });
  await s.client().request('apply.enqueue', { session: s.id, agents: ['check'] });
  await expect.poll(() => s.agent('check').status, soon).toBe('test');
  await s.say('hello');
  expect(s.told('alpha')).toHaveLength(0);
  await s.client().request('job.resume', { session: s.id, job: 1 });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
});

test('a held Verify and the step it holds wake once the session that leads the job', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  await sentBack(s);
  s.rows("UPDATE jobs SET owner = 'session'");
  await drop(s, 'alpha');
  const wakes = () =>
    s
      .main()
      .sent.filter((input) => input.text.includes('<rucher-wake ends="check:held,job 1:stuck">'));
  await expect.poll(() => wakes().length, soon).toBe(1);
});

test('a skipped Verify is named in the summary with what it leaves open', async () => {
  const s = await verified(heldSteps, ['alpha']);
  await found(s, 'implement');
  await drop(s, 'check');
  await s.client().request('job.step', { session: s.id, job: 1, step: 'v', action: 'skip' });
  await s.atWork('omega');
  await s.handIn('omega');
  await s.client().request('job.done', { session: s.id, job: 1, commit: false });
  const [job] = s.rows<{ summary: string }>('SELECT summary FROM jobs');
  expect(job!.summary).toContain('v (finding 1 open)');
});

test('a launch the user is to allow is proposed once the fixes are applied', async () => {
  const s = await verified(heldSteps, ['alpha']);
  writeFileSync(join(s.agent('check').isolated_space, 'small.txt'), 'small\n');
  await spawned(s);
  await expect.poll(() => s.agent('check').status, soon).toBe('apply');
  await s.applied('check');
  const proposal = async () => (await s.pending()).filter((item) => item.type === 'proposal');
  await expect.poll(async () => (await proposal()).length, soon).toBe(1);
  expect(s.agent('mender')).toBeUndefined();
  expect(await items(s)).toHaveLength(0);
});

test('a verify whose findings were all sent back leaves its report to nobody', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  await s.handIn('check', { findings: [big('send back s1')] });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  await expect
    .poll(() => s.runnersOf(s.lead().name).every((runner) => runner.closed), soon)
    .toBe(true);
  const mine = (await s.pending()).filter(
    (item) => item.agent === 'check' && item.expected?.who !== 'owner',
  );
  expect(mine).toEqual([]);
});
