import { expect, test } from 'vite-plus/test';
import {
  deliverProblem,
  DeliverSchema,
  KindFieldsSchema,
  parseThen,
  WorkflowStepSchema,
} from '../src/index.ts';

test('then elements parse into a primitive and its kind', () => {
  expect(parseThen('inject')).toEqual({ primitive: 'inject' });
  expect(parseThen('resume source')).toEqual({ primitive: 'resume source' });
  expect(parseThen('promote plan')).toEqual({ primitive: 'promote', kind: 'plan' });
  expect(parseThen('spawn review with accepted')).toEqual({
    primitive: 'spawn',
    kind: 'review',
    withAccepted: true,
  });
  for (const text of ['promote', 'spawn', 'promote plan with accepted', 'jump', 'inject now']) {
    expect(parseThen(text)).toBeUndefined();
  }
});

test('kind fields refuse unknown keys, repeats and bad values', () => {
  expect(
    KindFieldsSchema.parse({ access: ['read-only', 'isolated'], produces: { declared: 'all' } }),
  ).toEqual({ access: ['read-only', 'isolated'], produces: { declared: 'all' } });
  expect(KindFieldsSchema.safeParse({ tools: 'full' }).success).toBe(false);
  expect(KindFieldsSchema.safeParse({ supervisor: ['read', 'read'] }).success).toBe(false);
  expect(KindFieldsSchema.safeParse({ supervisor: ['commit'] }).success).toBe(false);
  expect(KindFieldsSchema.safeParse({ abbr: 'R' }).success).toBe(false);
});

test('deliver takes a bare level or a level and a target, main by default', () => {
  expect(DeliverSchema.parse('isolated')).toEqual({ level: 'isolated', target: 'main' });
  expect(DeliverSchema.parse({ level: 'pr', target: 'own' })).toEqual({
    level: 'pr',
    target: 'own',
  });
  expect(DeliverSchema.parse({ level: 'commit' })).toEqual({ level: 'commit', target: 'main' });
  expect(DeliverSchema.safeParse({ level: 'merge' }).success).toBe(false);
  expect(DeliverSchema.safeParse({ level: 'pr', target: 'own', push: true }).success).toBe(false);
  expect(KindFieldsSchema.parse({ deliver: 'commit' })).toEqual({
    deliver: { level: 'commit', target: 'main' },
  });
});

test('deliver refuses a pr on main and an apply on own', () => {
  expect(deliverProblem({ level: 'pr', target: 'main' })).toMatch(/pr needs target task or own/);
  expect(deliverProblem({ level: 'apply', target: 'own' })).toMatch(/never applied/);
  for (const level of ['isolated', 'apply', 'commit'] as const) {
    expect(deliverProblem({ level, target: 'main' })).toBeUndefined();
  }
  expect(deliverProblem({ level: 'pr', target: 'own' })).toBeUndefined();
  expect(deliverProblem({ level: 'commit', target: 'own' })).toBeUndefined();
});

test('a workflow step takes a run pair and a loop', () => {
  expect(
    WorkflowStepSchema.parse({
      kind: 'review',
      via: 'spawn',
      run: 'claude-code/opus',
      loop: { back: 'resume source', rounds: 2 },
    }),
  ).toEqual({
    kind: 'review',
    via: 'spawn',
    run: { harness: 'claude-code', model: 'opus' },
    loop: { back: 'resume source', rounds: 2 },
  });
  expect(WorkflowStepSchema.safeParse({ kind: 'review', run: 'gpt/x' }).success).toBe(false);
});
