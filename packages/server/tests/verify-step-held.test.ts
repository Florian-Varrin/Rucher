import { test } from 'vite-plus/test';
import { found, sentBack, spawned, drop, type Case, heldWhen } from './verify-step-fixture.ts';

const holding: Case[] = [
  {
    when: 'its own fixes are not applied',
    setup: (s) => s.change('check', 'fix'),
    held: true,
  },
  {
    when: 'a finding is not decided',
    setup: (s) => found(s, 'implement'),
    held: true,
  },
  {
    when: 'a finding is sent and its implement at work',
    setup: sentBack,
    held: true,
  },
  {
    when: 'a finding is sent and its rework applied',
    setup: async (s) => {
      await sentBack(s);
      await s.rework('alpha', 'fixed');
    },
    held: true,
    next: 'check',
  },
  {
    when: 'a finding is sent and its implement closed',
    setup: async (s) => {
      await sentBack(s);
      await drop(s, 'alpha');
    },
    held: true,
    told: 'alpha closed without its rework for finding 1 applied.',
  },
  {
    when: 'a finding is spawned and no agent started',
    setup: spawned,
    held: true,
    told: 'No agent was started for finding 1.',
  },
  {
    when: 'its job is stopped',
    setup: async (s) => {
      await sentBack(s);
      await s.client().request('job.stop', { session: s.id, job: 1 });
      await drop(s, 'alpha');
    },
    held: true,
  },
];

test.each(holding)('held when $when: $held', heldWhen);
