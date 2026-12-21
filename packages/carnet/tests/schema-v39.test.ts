import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, migrations, schemaVersion } from '../src/index.ts';

test('v39 adds the Later columns, and releases the items waiting on an agent that hands in', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 38);
  expect(schemaVersion(db)).toBe(38);
  const at = '2026-12-20T00:00:00.000Z';
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, interface, mode, created_at, last_active_at)
     VALUES ('s1', 'shop', 'main', 'active', 'idle', 'rucher', 'server', ?, ?)`,
  ).run(at, at);
  const insert = db.prepare(
    `INSERT INTO agents (session, name, task, status, started_at, updated_at, kind, kind_def)
     VALUES ('s1', ?, 't', ?, ?, ?, 'research', '{}')`,
  );
  insert.run('slow', 'running', at, at);
  insert.run('asks', 'review', at, at);
  migrate(db, 39);
  expect(schemaVersion(db)).toBe(39);
  expect(migrations.length).toBeGreaterThanOrEqual(39);
  expect(db.prepare('SELECT later, later_after FROM agents WHERE name = ?').get('asks')).toEqual({
    later: null,
    later_after: null,
  });
  expect(() => db.prepare("UPDATE agents SET later = 'soon'").run()).toThrow();
  db.prepare("UPDATE agents SET later = 'after', later_after = 'slow' WHERE name = 'asks'").run();
  db.prepare("UPDATE agents SET status = 'review' WHERE name = 'slow'").run();
  expect(db.prepare("SELECT later FROM agents WHERE name = 'asks'").get()).toEqual({
    later: 'recalled',
  });
});
