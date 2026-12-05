import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, migrations, schemaVersion } from '../src/index.ts';

const AT = '2026-11-01T00:00:00.000Z';

function v15Database(): DatabaseSync {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  for (const migration of migrations.slice(0, 15)) db.exec(migration);
  db.exec('PRAGMA user_version = 15');
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, cwd, created_at, last_active_at)
     VALUES ('shop-1', 'shop', 'auth', 'active', 'idle', '/home', ?, ?)`,
  ).run(AT, AT);
  db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, target, started_at, updated_at)
     VALUES ('shop-1', 'auth-check', 't', 'review', 'review', 'main', ?, ?)`,
  ).run(AT, AT);
  const finding = db.prepare(
    `INSERT INTO review_findings (session, agent, n, severity, text, decision, reason)
     VALUES ('shop-1', 'auth-check', ?, 'to_fix', 'x', ?, ?)`,
  );
  finding.run(1, 'ignored', 'fine');
  finding.run(2, null, null);
  return db;
}

test('v16 keeps every finding and accepts a fix still to route', () => {
  const db = v15Database();
  migrate(db);
  expect(schemaVersion(db)).toBe(migrations.length);
  expect(db.prepare('SELECT n, decision, reason FROM review_findings ORDER BY n').all()).toEqual([
    { n: 1, decision: 'ignored', reason: 'fine' },
    { n: 2, decision: null, reason: null },
  ]);
  db.prepare("UPDATE review_findings SET decision = 'fix' WHERE n = 2").run();
  expect(() =>
    db.prepare("UPDATE review_findings SET decision = 'later' WHERE n = 2").run(),
  ).toThrow(/CHECK/);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});
