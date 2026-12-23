import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import {
  addAgentLines,
  listAgentLines,
  MEMORY_DB,
  migrate,
  purgeAgentLines,
  schemaVersion,
} from '../src/index.ts';

function open() {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  const at = '2026-12-20T00:00:00.000Z';
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, interface, mode, created_at, last_active_at)
     VALUES ('s1', 'shop', 'main', 'active', 'idle', 'rucher', 'server', ?, ?)`,
  ).run(at, at);
  return db;
}

test('v37 keeps the agents log of a session, oldest first, and a week of it', () => {
  const db = open();
  expect(schemaVersion(db)).toBeGreaterThanOrEqual(37);
  let now = new Date('2026-12-01T00:00:00.000Z');
  const ctx = { db, now: () => now, workspace: 'shop', documents: {} } as never;
  addAgentLines(ctx, 's1', '2026-12-01T00:00:00.000Z', [
    { agent: 'cache', text: 'launched · implement' },
  ]);
  now = new Date('2026-12-10T00:00:00.000Z');
  addAgentLines(ctx, 's1', '2026-12-10T00:00:00.000Z', [
    { agent: 'cache', text: 'finished · apply' },
    { agent: 'look', text: 'closed' },
  ]);
  expect(listAgentLines(ctx, 's1').map((line) => line.text)).toEqual([
    'launched · implement',
    'finished · apply',
    'closed',
  ]);
  expect(listAgentLines(ctx, 's1', 2).map((line) => line.text)).toEqual([
    'finished · apply',
    'closed',
  ]);
  expect(purgeAgentLines(ctx)).toBe(1);
  expect(listAgentLines(ctx, 's1')).toHaveLength(2);
});

test('v37: a session deleted takes its lines', () => {
  const db = open();
  const ctx = { db, now: () => new Date(), workspace: 'shop', documents: {} } as never;
  addAgentLines(ctx, 's1', '2026-12-10T00:00:00.000Z', [{ agent: 'cache', text: 'closed' }]);
  db.prepare("DELETE FROM sessions WHERE id = 's1'").run();
  expect(db.prepare('SELECT COUNT(*) AS n FROM agent_lines').get()).toEqual({ n: 0 });
});
