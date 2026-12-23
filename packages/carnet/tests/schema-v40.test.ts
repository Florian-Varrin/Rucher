import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

test('v40 gives a launch proposal its problem, none on the ones already stored', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 39);
  const at = '2026-12-21T00:00:00.000Z';
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, interface, mode, created_at, last_active_at)
     VALUES ('s1', 'shop', 'main', 'active', 'idle', 'rucher', 'server', ?, ?)`,
  ).run(at, at);
  db.prepare(
    `INSERT INTO launch_proposals (session, status, request, fields, created_at, updated_at)
     VALUES ('s1', 'ready', '{"instruction":"cache it"}',
       '{"name":"cache","task":"Cache it","kind":"implement"}', ?, ?)`,
  ).run(at, at);
  const before = db.prepare('SELECT * FROM launch_proposals').get();
  migrate(db, 40);
  expect(schemaVersion(db)).toBe(40);
  expect(db.prepare('SELECT * FROM launch_proposals').get()).toEqual({ ...before, problem: null });
});
