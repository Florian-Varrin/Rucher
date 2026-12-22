import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

test('v42 keeps the agents already stored as having something to apply', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 41);
  const at = '2026-12-22T00:00:00.000Z';
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, interface, mode, created_at, last_active_at)
     VALUES ('s1', 'shop', 'main', 'active', 'idle', 'rucher', 'server', ?, ?)`,
  ).run(at, at);
  db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, kind_def, started_at, updated_at)
     VALUES ('s1', 'cache', 't', 'apply', 'implement', '{}', ?, ?)`,
  ).run(at, at);
  migrate(db, 42);
  expect(schemaVersion(db)).toBe(42);
  expect(db.prepare('SELECT name, status, nothing_to_apply FROM agents').all()).toEqual([
    { name: 'cache', status: 'apply', nothing_to_apply: 0 },
  ]);
});
