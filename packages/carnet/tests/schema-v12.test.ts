import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, migrations, schemaVersion } from '../src/index.ts';

const AT = '2026-11-01T00:00:00.000Z';

function v11Database(): DatabaseSync {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  for (const migration of migrations.slice(0, 11)) db.exec(migration);
  db.exec('PRAGMA user_version = 11');
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, cwd, created_at, last_active_at)
     VALUES ('shop-1', 'shop', 'auth', 'active', 'idle', '/home', ?, ?)`,
  ).run(AT, AT);
  const agent = db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, started_at, updated_at)
     VALUES ('shop-1', ?, 't', ?, ?, ?, ?)`,
  );
  agent.run('tested', 'commit', 'implement', AT, AT);
  agent.run('fork', 'branch', 'analyze', AT, AT);
  agent.run('banner', 'apply', 'implement', AT, AT);
  db.prepare(
    `INSERT INTO agent_questions (session, agent, n, text, recommendation)
     VALUES ('shop-1', 'fork', 1, 'Which?', 'This')`,
  ).run();
  db.prepare(
    "INSERT INTO table_items (session, text, status, updated_at) VALUES ('shop-1', 'tested tested, commit next', 'commit', ?)",
  ).run(AT);
  return db;
}

const statusOf = (db: DatabaseSync, name: string) =>
  (db.prepare('SELECT status FROM agents WHERE name = ?').get(name) as { status: string }).status;

test('v12 moves commit and branch agents and table lines to test, and keeps their questions', () => {
  const db = v11Database();
  migrate(db);
  expect(schemaVersion(db)).toBe(migrations.length);
  expect(statusOf(db, 'tested')).toBe('test');
  expect(statusOf(db, 'fork')).toBe('test');
  expect(statusOf(db, 'banner')).toBe('apply');
  expect((db.prepare('SELECT status FROM table_items').get() as { status: string }).status).toBe(
    'test',
  );
  expect(db.prepare('SELECT count(*) AS n FROM agent_questions').get()).toEqual({ n: 1 });
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

test('v12 refuses the removed statuses', () => {
  const db = v11Database();
  migrate(db);
  for (const status of ['commit', 'branch']) {
    expect(() =>
      db
        .prepare(
          `INSERT INTO agents (session, name, status, kind, kind_def, started_at, updated_at)
           VALUES ('shop-1', ?, ?, 'plan', '{}', ?, ?)`,
        )
        .run(`x-${status}`, status, AT, AT),
    ).toThrow(/CHECK/);
  }
});

test('v12 adds an empty plugin version to existing sessions', () => {
  const db = v11Database();
  migrate(db, 12);
  expect(db.prepare('SELECT blocked_on FROM agents LIMIT 1').get()).toEqual({ blocked_on: null });
  expect(db.prepare('SELECT plugin_version FROM sessions').get()).toEqual({
    plugin_version: null,
  });
});
