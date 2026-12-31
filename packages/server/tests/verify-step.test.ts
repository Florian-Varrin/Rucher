import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { soon, implement, verify, after, big, verified } from './verify-step-fixture.ts';

test('a clean verify passes and what follows it starts', async () => {
  const s = await verified(
    [implement('s1', 'alpha'), verify('v', ['s1']), after(['v'])],
    ['alpha'],
  );
  await s.handIn('check');
  await s.atWork('omega');
  expect(s.agent('check').status).toBe('closed');
});

test('a small fix holds what follows until it is applied', async () => {
  const s = await verified(
    [implement('s1', 'alpha'), verify('v', ['s1']), after(['v'])],
    ['alpha'],
  );
  await s.change('check', 'fix');
  expect(s.agent('omega')).toBeUndefined();
  await s.applied('check');
  await s.atWork('omega');
  expect(existsSync(join(s.repo, 'check.txt'))).toBe(true);
});

test('a big finding goes back to its implement, then verify runs again', async () => {
  const s = await verified(
    [implement('s1', 'alpha'), verify('v', ['s1']), after(['v'])],
    ['alpha'],
  );
  await s.handIn('check', { findings: [big('send back s1')] });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  expect(s.agent('omega')).toBeUndefined();
  await s.rework('alpha', 'fixed');
  const second = await s.again(2);
  expect(s.rows("SELECT status FROM agents WHERE name LIKE 'check%' ORDER BY id")[0]).toEqual({
    status: 'closed',
  });
  expect(s.agent('omega')).toBeUndefined();
  await s.handIn(second);
  await s.atWork('omega');
  expect(s.told('alpha')).toHaveLength(1);
});

test('the fixes of a verify are applied before its round goes out', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  writeFileSync(join(s.agent('check').isolated_space, 'small.txt'), 'small\n');
  await s.handIn('check', { findings: [big('send back alpha')] });
  await expect.poll(() => s.agent('check').status, soon).toBe('apply');
  expect(s.told('alpha')).toHaveLength(0);
  await s.applied('check');
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
});

test('two implements get one round, and verify runs once both are applied', async () => {
  const s = await verified(
    [implement('s1', 'alpha'), implement('s2', 'bravo'), verify('v', ['s1', 's2'])],
    ['alpha', 'bravo'],
  );
  await s.handIn('check', { findings: [big('send back s1'), big('send back s2', 'other')] });
  await expect.poll(() => s.told('alpha').length + s.told('bravo').length, soon).toBe(2);
  await s.rework('alpha', 'one');
  expect(s.checks()).toBe(1);
  await s.rework('bravo', 'two');
  await s.again(2);
});

test('a finding for a closed implement goes to a new agent', async () => {
  const s = await verified([implement('s1', 'alpha'), verify('v', ['s1'])], ['alpha']);
  await s.client().request('apply.commit', { session: s.id, agents: ['alpha'] });
  await expect.poll(() => s.agent('alpha').status, soon).toBe('closed');
  await s.handIn('check', { findings: [big('send back s1')] });
  const count = () => s.rows("SELECT id FROM agents WHERE name LIKE 'alpha%'").length;
  await expect.poll(count, soon).toBe(2);
  const next = s
    .rows<{ name: string }>("SELECT name FROM agents WHERE name LIKE 'alpha%' ORDER BY id")
    .at(-1)!.name;
  await s.atWork(next);
  const replies: string[] = [];
  s.client().on('chat.message', (message) => {
    if (message.agent === next && message.role === 'assistant') replies.push(message.text);
  });
  await s.say(`call agent_brief ${JSON.stringify({ name: next })}`, next);
  await expect.poll(() => replies.join('\n'), soon).toContain('Fix what the verify found');
  await s.rework(next, 'again');
  await s.again(2);
});

test('after two rounds what is left stays with whoever leads the job', async () => {
  const s = await verified(
    [implement('s1', 'alpha'), verify('v', ['s1']), after(['v'])],
    ['alpha'],
  );
  let name = 'check';
  for (const round of [1, 2]) {
    await s.handIn(name, { findings: [big('send back s1')] });
    await expect.poll(() => s.told('alpha').length, soon).toBe(round);
    await s.rework('alpha', `round ${round}`);
    name = await s.again(round + 1);
  }
  await s.handIn(name, { findings: [big('send back s1')] });
  const refused = await s.call('review_decide', {
    name,
    decisions: [{ n: 1, decision: 'sent' }],
  });
  expect(refused).toContain('has sent work back 2 times');
  expect(s.told('alpha')).toHaveLength(2);
  expect(s.agent('omega')).toBeUndefined();
  await s.call('review_decide', {
    name,
    decisions: [{ n: 1, decision: 'ignored', reason: 'later' }],
  });
  await s.atWork('omega');
});
