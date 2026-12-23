import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

test('v35 adds the launch cards to the changes feed', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 34);
  const at = '2026-12-20T00:00:00.000Z';
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, interface, mode, created_at, last_active_at)
     VALUES ('s1', 'shop', 'main', 'active', 'idle', 'rucher', 'server', ?, ?)`,
  ).run(at, at);
  migrate(db, 35);
  expect(schemaVersion(db)).toBe(35);
  db.prepare(
    `INSERT INTO launch_cards (session, status, request, created_at, updated_at)
     VALUES ('s1', 'requested', '{}', ?, ?)`,
  ).run(at, at);
  expect(
    db
      .prepare(
        "SELECT workspace, session, entity, op, payload FROM changes WHERE entity = 'launch_card'",
      )
      .all(),
  ).toEqual([
    {
      workspace: 'shop',
      session: 's1',
      entity: 'launch_card',
      op: 'insert',
      payload: '{"status":"requested"}',
    },
  ]);
  expect(() =>
    db
      .prepare(
        "INSERT INTO launch_cards (session, status, request, created_at, updated_at) VALUES ('s1', 'bogus', '{}', ?, ?)",
      )
      .run(at, at),
  ).toThrow();
});
