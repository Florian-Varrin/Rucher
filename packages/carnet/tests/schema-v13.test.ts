import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, migrations, schemaVersion } from '../src/index.ts';

const AT = '2026-11-01T00:00:00.000Z';

test('v13 adds an empty sandbox column and keeps the agents', () => {
  const db = new DatabaseSync(MEMORY_DB);
  for (const migration of migrations.slice(0, 12)) db.exec(migration);
  db.exec('PRAGMA user_version = 12');
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, cwd, created_at, last_active_at)
     VALUES ('shop-1', 'shop', 'auth', 'active', 'idle', '/home', ?, ?)`,
  ).run(AT, AT);
  db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, started_at, updated_at)
     VALUES ('shop-1', 'scout', 't', 'review', 'research', ?, ?)`,
  ).run(AT, AT);
  migrate(db);
  expect(schemaVersion(db)).toBe(migrations.length);
  expect(db.prepare('SELECT name, sandbox FROM agents').all()).toEqual([
    { name: 'scout', sandbox: null },
  ]);
});
