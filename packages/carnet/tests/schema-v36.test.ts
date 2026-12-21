import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

test('v36 renames the launch cards to launch proposals, rows and feed included', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 35);
  const at = '2026-12-20T00:00:00.000Z';
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, interface, mode, created_at, last_active_at)
     VALUES ('s1', 'shop', 'main', 'active', 'idle', 'rucher', 'server', ?, ?)`,
  ).run(at, at);
  db.prepare(
    `INSERT INTO launch_cards (session, status, request, card, created_at, updated_at)
     VALUES ('s1', 'ready', '{}', '{"name":"cache"}', ?, ?)`,
  ).run(at, at);
  migrate(db, 36);
  expect(schemaVersion(db)).toBe(36);
  expect(db.prepare('SELECT id, status, fields FROM launch_proposals').all()).toEqual([
    { id: 1, status: 'ready', fields: '{"name":"cache"}' },
  ]);
  expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name LIKE 'launch_card%'").all()).toEqual(
    [],
  );
  expect(db.prepare('SELECT DISTINCT entity FROM changes WHERE id = ?').all('1')).toEqual([
    { entity: 'launch_proposal' },
  ]);

  db.prepare("UPDATE launch_proposals SET status = 'dismissed' WHERE id = 1").run();
  expect(
    db
      .prepare(
        "SELECT entity, op, payload FROM changes WHERE entity = 'launch_proposal' ORDER BY seq DESC LIMIT 1",
      )
      .get(),
  ).toEqual({ entity: 'launch_proposal', op: 'update', payload: '{"status":"dismissed"}' });
});
