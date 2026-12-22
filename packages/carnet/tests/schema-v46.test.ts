import { expect, test } from 'vite-plus/test';
import {
  freezePlan,
  latestPlan,
  listPlanVersions,
  migrate,
  savePlanVersion,
  schemaVersion,
} from '../src/index.ts';
import { addAgent, addSession, databaseAt, testContext } from './jobs-helpers.ts';

test('v46 adds no version to the plans already handed in', () => {
  const db = databaseAt(45);
  addSession(db, 's1');
  const agentId = addAgent(db, 's1', 'cart', { status: 'review' });
  migrate(db, 46);
  expect(schemaVersion(db)).toBe(46);
  expect(latestPlan(testContext(db), agentId)).toBeUndefined();
  expect(db.prepare('SELECT name, status FROM agents').all()).toEqual([
    { name: 'cart', status: 'review' },
  ]);
});

test('a save on an old version is refused, and an approved plan takes no edit', () => {
  const db = databaseAt();
  addSession(db, 's1');
  const ctx = testContext(db);
  const agentId = addAgent(db, 's1', 'cart');
  expect(freezePlan(ctx, agentId)).toBeUndefined();
  expect(savePlanVersion(ctx, agentId, 'agent', 'one', 0).n).toBe(1);
  expect(savePlanVersion(ctx, agentId, 'supervisor', 'two', 1).n).toBe(2);

  let refused: unknown;
  try {
    savePlanVersion(ctx, agentId, 'session', 'three', 1);
  } catch (error) {
    refused = error;
  }
  expect(refused).toMatchObject({ code: 'PLAN_CHANGED', data: { version: 2, content: 'two' } });

  expect(freezePlan(ctx, agentId)?.frozenAt).not.toBeNull();
  expect(() => savePlanVersion(ctx, agentId, 'supervisor', 'three', 2)).toThrowError(
    expect.objectContaining({ code: 'PLAN_FROZEN' }),
  );
  expect(savePlanVersion(ctx, agentId, 'agent', 'three', 2)).toMatchObject({
    n: 3,
    frozenAt: null,
  });
  expect(listPlanVersions(ctx, agentId).map((version) => version.content)).toEqual([
    'one',
    'two',
    'three',
  ]);
});
