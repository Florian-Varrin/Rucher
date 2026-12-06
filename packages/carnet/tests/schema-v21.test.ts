import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { CHANGE_TRIGGER_NAMES, MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

const AT = '2026-11-01T00:00:00.000Z';

test('v21 adds an empty changes feed that every later write fills', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 20);
  db.exec(`
    INSERT INTO sessions (id, workspace, name, kind, status, created_at, last_active_at)
    VALUES ('s1', 'shop', 'shop-cache', 'active', 'idle', '${AT}', '${AT}');
    INSERT INTO agents (id, session, name, status, kind, kind_def, started_at, updated_at)
    VALUES (3, 's1', 'ring', 'running', 'plan', '{}', '${AT}', '${AT}');
  `);
  migrate(db, 21);
  expect(schemaVersion(db)).toBe(21);
  expect(db.prepare('SELECT COUNT(*) AS n FROM changes').get()).toEqual({ n: 0 });
  const triggers = (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]
  ).map((row) => row.name);
  expect(triggers).toEqual(expect.arrayContaining([...CHANGE_TRIGGER_NAMES]));

  db.prepare("UPDATE agents SET status = 'review' WHERE id = 3").run();
  db.exec("ALTER TABLE agents ADD COLUMN later TEXT; UPDATE agents SET later = 'x' WHERE id = 3;");
  expect(
    db.prepare('SELECT workspace, session, entity, id, op, payload FROM changes').all(),
  ).toEqual(
    [
      {
        workspace: 'shop',
        session: 's1',
        entity: 'agent',
        id: '3',
        op: 'update',
        payload: '{"status":"review"}',
      },
      {
        workspace: 'shop',
        session: 's1',
        entity: 'agent',
        id: '3',
        op: 'update',
        payload: '{"status":"review"}',
      },
    ].map((row) => expect.objectContaining(row)),
  );
});
