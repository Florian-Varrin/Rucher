import { expect, test } from 'vite-plus/test';
import {
  applyStatus,
  enqueueApplies,
  getAgentById,
  migrate,
  nextApply,
  schemaVersion,
  updateAgent,
} from '../src/index.ts';
import { addAgent, addSession, databaseAt, testContext } from './jobs-helpers.ts';

function populated() {
  const db = databaseAt(48);
  addSession(db, 's1');
  const ids = ['apply', 'test', 'review', 'closed'].map((status) =>
    addAgent(db, 's1', `cart-${status}`, { status }),
  );
  db.prepare('UPDATE agents SET isolated_space = ?, provider_data = ? WHERE id = ?').run(
    '/run/shop/worktrees/cart',
    '{"baseCommit":"abc123"}',
    ids[0]!,
  );
  return { db, ids };
}

const rows = (db: ReturnType<typeof databaseAt>, table: string) =>
  db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();

test('v49 adds empty apply tables and changes no row', () => {
  const { db } = populated();
  const tables = ['sessions', 'agents', 'events', 'changes'];
  const before = tables.map((table) => rows(db, table));

  migrate(db);

  expect(schemaVersion(db)).toBeGreaterThanOrEqual(49);
  expect(tables.map((table) => rows(db, table))).toEqual(before);
  for (const table of ['applies', 'apply_repos', 'apply_locks']) {
    expect(rows(db, table)).toEqual([]);
  }
});

test('v49 leaves agents applied before it coherent: in no queue, no stack, and applicable', () => {
  const { db, ids } = populated();

  migrate(db);

  const ctx = testContext(db);
  expect(applyStatus(ctx)).toEqual([]);
  expect(nextApply(ctx)).toBeUndefined();
  expect(getAgentById(ctx, ids[1]!)).toMatchObject({ status: 'test' });
  updateAgent(ctx, 's1', 'cart-test', { status: 'running' });
  enqueueApplies(ctx, [{ agentId: ids[0]!, repos: ['/shop-api'] }]);
  expect(nextApply(ctx)).toMatchObject({ agent: 'cart-apply', state: 'queued' });
});
