import { expect, test } from 'vite-plus/test';
import {
  CHANGE_TRIGGER_NAMES,
  migrate,
  readChanges,
  schemaVersion,
  UNFED_TABLES,
} from '../src/index.ts';
import { databaseAt } from './jobs-helpers.ts';

const SEED = `
INSERT INTO sessions (id, name, status, created_at, last_active_at, mode, interface, workspace)
  VALUES ('s1', 'cart', 'idle', 'now', 'now', 'server', 'rucher', 'shop');
INSERT INTO jobs (id, session, title, created_at, updated_at) VALUES (1, 's1', 'Carts', 'now', 'now');
INSERT INTO agents (id, session, name, task, kind, kind_def, status, started_at, updated_at, job)
  VALUES (1, 's1', 'look', 't', 'free', '{}', 'apply', 'now', 'now', 1);
INSERT INTO applies (id, agent_id, request, state, created_at, updated_at)
  VALUES (1, 1, 1, 'queued', 'now', 'now');
INSERT INTO apply_repos (apply_id, repo) VALUES (1, '/shop-api');
INSERT INTO token_limits (id, harness, models, since, sessions)
  VALUES (1, 'claude-code', '', 'now', '["s1"]');
`;

function told(db: ReturnType<typeof databaseAt>, sql: string): string[] {
  const since = readChanges(db, null, 0).at(-1)?.seq ?? 0;
  db.exec(sql);
  return readChanges(db, null, since).map(({ entity, session, workspace, op }) =>
    [entity, session, workspace, op].join(' '),
  );
}

test('v68 keeps the rows of a v67 database and tells their changes from then on', () => {
  const db = databaseAt(67);
  db.exec(SEED);

  migrate(db, 68);

  expect(schemaVersion(db)).toBe(68);
  expect(told(db, "UPDATE applies SET state = 'blocked', blocked = '[]' WHERE id = 1")).toEqual([
    'apply s1 shop update',
  ]);
  const lock = `INSERT INTO apply_locks (repo, operation, taken_at)
    VALUES ('/shop-api', 'commit', 'now')`;
  expect(told(db, lock)).toEqual(['apply   update']);
  expect(told(db, 'UPDATE token_limits SET lifted = 1')).toEqual(['token_limit s1 shop update']);
  const spec = `INSERT INTO spec_folders (session, path, index_file, added_at)
    VALUES ('s1', '/spec', 'rucher-index.yaml', 'now')`;
  expect(told(db, spec)).toEqual(['spec_folder s1 shop insert']);
  // Cascaded rows tell nothing of their own: the agent's delete is the change.
  expect(() => db.exec('DELETE FROM agents WHERE id = 1')).not.toThrow();
});

test('every table tells its changes or says why it needs not', () => {
  const db = databaseAt(68);
  migrate(db);
  const names = (sql: string) =>
    (db.prepare(sql).all() as { name: string }[]).map(({ name }) => name);
  const triggers = new Set(names("SELECT name FROM sqlite_master WHERE type = 'trigger'"));
  // Virtual tables and their shadows index other rows.
  const tables = names(
    `SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'
     AND name NOT LIKE 'sqlite_%' ORDER BY name`,
  );
  const fed = tables.filter((table) => triggers.has(`${table}_changes_insert`));

  expect(tables.filter((table) => !fed.includes(table) && !UNFED_TABLES[table])).toEqual([]);
  expect(Object.keys(UNFED_TABLES).filter((table) => fed.includes(table))).toEqual([]);
  expect(Object.keys(UNFED_TABLES).filter((table) => !tables.includes(table))).toEqual([]);
  expect(CHANGE_TRIGGER_NAMES.filter((name) => !triggers.has(name))).toEqual([]);
});
