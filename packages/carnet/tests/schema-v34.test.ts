import { expect, test } from 'vite-plus/test';
import { migrate, schemaVersion } from '../src/index.ts';
import { databaseAt } from './jobs-helpers.ts';

const CREATED = '2026-12-18T00:00:00.000Z';
const ACTIVE = '2026-12-19T00:00:00.000Z';

test('v34 dates the archive and drops the summary, keeping rows, parents, triggers and links', () => {
  const db = databaseAt(33);
  const insert = db.prepare(
    `INSERT INTO sessions (id, workspace, name, purpose, kind, status, parent_id, summary, effort,
       created_at, last_active_at)
     VALUES (?, 'shop', ?, ?, ?, ?, ?, ?, 'high', ?, ?)`,
  );
  insert.run('root', 'auth', 'Login', 'active', 'archived', null, 'recap', CREATED, ACTIVE);
  insert.run('child', 'cart', 'Cart', 'active', 'running', 'root', null, CREATED, ACTIVE);
  insert.run('leaf', null, null, 'temp', 'idle', 'child', null, CREATED, ACTIVE);
  db.prepare("INSERT INTO events (session, at, type) VALUES ('root', ?, 'tested')").run(ACTIVE);
  const triggers = () =>
    db
      .prepare("SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
      .all();
  const before = triggers();

  migrate(db, 34);

  expect(schemaVersion(db)).toBe(34);
  const shared = { purpose: null, effort: 'high', created_at: CREATED, last_active_at: ACTIVE };
  expect(
    db
      .prepare(
        `SELECT id, name, purpose, kind, status, parent_id, effort, created_at, last_active_at,
           archived_at FROM sessions ORDER BY rowid`,
      )
      .all(),
  ).toEqual([
    {
      ...shared,
      id: 'root',
      name: 'auth',
      purpose: 'Login',
      kind: 'active',
      status: 'idle',
      parent_id: null,
      archived_at: ACTIVE,
    },
    {
      ...shared,
      id: 'child',
      name: 'cart',
      purpose: 'Cart',
      kind: 'active',
      status: 'running',
      parent_id: 'root',
      archived_at: null,
    },
    {
      ...shared,
      id: 'leaf',
      name: null,
      kind: 'temp',
      status: 'idle',
      parent_id: 'child',
      archived_at: null,
    },
  ]);
  const columns = db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
  expect(columns.map((column) => column.name)).not.toContain('summary');
  expect(triggers()).toEqual(before);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(() => db.prepare("DELETE FROM sessions WHERE id = 'root'").run()).toThrow(/FOREIGN KEY/);

  db.exec('DELETE FROM changes');
  db.prepare("UPDATE sessions SET purpose = 'Checkout' WHERE id = 'child'").run();
  expect(db.prepare('SELECT workspace, session, entity, op FROM changes').all()).toEqual([
    { workspace: 'shop', session: 'child', entity: 'session', op: 'update' },
  ]);
  expect(
    db
      .prepare("SELECT title, body FROM search_docs WHERE source = 'session' AND session = 'child'")
      .all(),
  ).toEqual([{ title: 'cart', body: 'Checkout' }]);
});
