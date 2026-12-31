import { expect, test } from 'vite-plus/test';
import {
  soon,
  big,
  verified,
  heldSteps,
  decide,
  found,
  sentBack,
  spawned,
  items,
  drop,
  mender,
  type Case,
  heldWhen,
} from './verify-step-fixture.ts';

const releasing: Case[] = [
  {
    when: 'a finding is fixed',
    setup: async (s) => {
      await found(s, 'implement');
      await decide(s, 'fixed');
    },
    held: false,
  },
  {
    when: 'a finding is ignored',
    setup: async (s) => {
      await found(s, 'implement');
      await decide(s, 'ignored', { reason: 'later' });
    },
    held: false,
  },
  {
    when: 'its step is skipped',
    setup: async (s) => {
      await found(s, 'implement');
      await drop(s, 'check');
      await s.client().request('job.step', { session: s.id, job: 1, step: 'v', action: 'skip' });
    },
    held: false,
  },
];

test.each(releasing)('held when $when: $held', heldWhen);

test('a finding spawned beside one sent is not lost by a new run', async () => {
  const s = await verified(heldSteps, ['alpha']);
  await s.handIn('check', { findings: [big('send back s1'), big('implement', 'other')] });
  await s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 2, decision: 'spawned', agent: 'mender', kind: 'implement' }],
  });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  await s.rework('alpha', 'fixed');
  await s.say('hello');
  expect(s.checks()).toBe(1);
  expect(s.agent('omega')).toBeUndefined();
  await s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 2, decision: 'fixed' }],
    override: true,
  });
  await s.again(2);
});

test('a launch that waits for the user does not hold the verify', async () => {
  const s = await verified(heldSteps, ['alpha']);
  await spawned(s);
  await s.call('agent_create', mender);
  await s.say('hello');
  expect(await items(s)).toHaveLength(0);
});

test.each(['fixed', 'ignored'])('a held verify is settled from its item: %s', async (choice) => {
  const s = await verified(heldSteps, ['alpha']);
  await sentBack(s);
  await drop(s, 'alpha');
  await expect.poll(async () => (await items(s)).length, soon).toBe(1);
  const [item] = await items(s);
  await s.client().request('pending.reply', {
    session: s.id,
    item: item!.id,
    option: `verify:${choice}`,
  });
  await s.atWork('omega');
  expect(await items(s)).toHaveLength(0);
});

test('settling a held verify leaves the findings under rework to their implement', async () => {
  const s = await verified(heldSteps, ['alpha']);
  await s.handIn('check', { findings: [big('send back s1'), big('implement', 'other')] });
  await s.call('review_decide', {
    name: 'check',
    decisions: [{ n: 2, decision: 'spawned', agent: 'mender', kind: 'implement' }],
  });
  await expect.poll(() => s.told('alpha').length, soon).toBe(1);
  await expect.poll(async () => (await items(s)).length, soon).toBe(1);
  const [item] = await items(s);
  expect(item!.text).toContain('finding 2');
  expect(item!.text).not.toContain('finding 1');
  expect(item!.text).not.toContain('1, 2');
  await s.client().request('pending.reply', {
    session: s.id,
    item: item!.id,
    option: 'verify:ignored',
  });
  await s.say('hello');
  expect(s.agent('omega')).toBeUndefined();
  await s.rework('alpha', 'fixed');
  await s.handIn(await s.again(2));
  await s.atWork('omega');
});
