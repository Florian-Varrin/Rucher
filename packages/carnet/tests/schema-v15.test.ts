import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, migrations, schemaVersion } from '../src/index.ts';

const AT = '2026-11-01T00:00:00.000Z';
const LATER = '2026-11-02T00:00:00.000Z';

test('v15 starts status_since from the last update of each agent', () => {
  const db = new DatabaseSync(MEMORY_DB);
  for (const migration of migrations.slice(0, 14)) db.exec(migration);
  db.exec('PRAGMA user_version = 14');
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, cwd, created_at, last_active_at)
     VALUES ('shop-1', 'shop', 'auth', 'active', 'idle', '/home', ?, ?)`,
  ).run(AT, AT);
  db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, started_at, updated_at)
     VALUES ('shop-1', 'scout', 't', 'review', 'research', ?, ?)`,
  ).run(AT, LATER);
  migrate(db);
  expect(schemaVersion(db)).toBe(migrations.length);
  expect(db.prepare('SELECT name, status_since FROM agents').all()).toEqual([
    { name: 'scout', status_since: LATER },
  ]);
});
