import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { V20_KIND_DEFS } from '../src/db/v20-kind-defs.ts';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

const SESSION = '0360889d-99c7-4c8f-8447-50ce30696e5a';
const AT = '2026-12-17T00:00:00.000Z';

test('v30 lets an agent wait blocked with its cause, keeping its rows, triggers and links', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 29);
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, created_at, last_active_at)
     VALUES (?, 'shop', 'shop', 'active', 'idle', ?, ?)`,
  ).run(SESSION, AT, AT);
  db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, kind_def, harness, started_at, updated_at)
     VALUES (?, 'fix', 'Fix the hook', 'apply', 'implement', ?, 'claude-code', ?, ?)`,
  ).run(SESSION, JSON.stringify(V20_KIND_DEFS.implement), AT, AT);
  db.prepare(
    "INSERT INTO agent_questions (agent_id, n, text, recommendation) VALUES (1, 1, 'Retry?', 'yes')",
  ).run();
  expect(() => db.prepare("UPDATE agents SET status = 'blocked' WHERE name = 'fix'").run()).toThrow(
    /CHECK/,
  );

  migrate(db, 30);
  expect(schemaVersion(db)).toBe(30);

  expect(db.prepare('SELECT id, name, task, status, harness FROM agents').all()).toEqual([
    { id: 1, name: 'fix', task: 'Fix the hook', status: 'apply', harness: 'claude-code' },
  ]);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  const changes = () =>
    (db.prepare("SELECT count(*) AS n FROM changes WHERE entity = 'agent'").get() as { n: number })
      .n;
  const before = changes();
  db.prepare(
    "UPDATE agents SET status = 'blocked', blocked_cause = 'port taken' WHERE name = 'fix'",
  ).run();
  expect(changes()).toBe(before + 1);
  db.prepare("UPDATE agents SET task = 'Fix the webhook' WHERE name = 'fix'").run();
  expect(db.prepare("SELECT title, body FROM search_docs WHERE source = 'agent'").all()).toEqual([
    { title: 'fix', body: 'Fix the webhook' },
  ]);
  db.prepare("DELETE FROM agents WHERE name = 'fix'").run();
  expect(db.prepare('SELECT count(*) AS n FROM agent_questions').get()).toEqual({ n: 0 });
});
