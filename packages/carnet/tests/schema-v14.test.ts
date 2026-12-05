import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, migrations, schemaVersion } from '../src/index.ts';

const AT = '2026-11-01T00:00:00.000Z';

function v13Database(): DatabaseSync {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  for (const migration of migrations.slice(0, 13)) db.exec(migration);
  db.exec('PRAGMA user_version = 13');
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, cwd, created_at, last_active_at)
     VALUES ('shop-1', 'shop', 'auth', 'active', 'idle', '/home', ?, ?)`,
  ).run(AT, AT);
  const agent = db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, promoted_from, blocked_on, sandbox,
       started_at, updated_at)
     VALUES ('shop-1', ?, 't', ?, ?, ?, ?, ?, ?, ?)`,
  );
  agent.run('cache', 'answer', 'analyze', null, null, '/run/sandboxes/cache', AT, AT);
  agent.run('sso', 'apply', 'implement', 'analyze', null, null, AT, AT);
  agent.run('why', 'running', 'research', null, 'sso', null, AT, AT);
  db.prepare(
    `INSERT INTO agent_questions (session, agent, n, text, recommendation)
     VALUES ('shop-1', 'cache', 1, 'Which?', 'This')`,
  ).run();
  return db;
}

test('v14 renames the analyze kind to plan and keeps every column and question', () => {
  const db = v13Database();
  migrate(db);
  expect(schemaVersion(db)).toBe(migrations.length);
  expect(
    db
      .prepare('SELECT name, kind, promoted_from, blocked_on, sandbox FROM agents ORDER BY name')
      .all(),
  ).toEqual([
    {
      name: 'cache',
      kind: 'plan',
      promoted_from: null,
      blocked_on: null,
      sandbox: '/run/sandboxes/cache',
    },
    { name: 'sso', kind: 'implement', promoted_from: 'plan', blocked_on: null, sandbox: null },
    { name: 'why', kind: 'research', promoted_from: null, blocked_on: 'sso', sandbox: null },
  ]);
  expect(db.prepare('SELECT agent, n FROM agent_questions').all()).toEqual([
    { agent: 'cache', n: 1 },
  ]);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(() =>
    db
      .prepare(
        `INSERT INTO agents (session, name, status, kind, started_at, updated_at)
         VALUES ('shop-1', 'old', 'running', 'analyze', ?, ?)`,
      )
      .run(AT, AT),
  ).toThrow(/CHECK/);
});
