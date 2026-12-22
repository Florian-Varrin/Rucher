import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

test("v41 dates the end of a thread's turn, and leaves the turns already stored open", () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 40);
  const at = '2026-12-21T00:00:00.000Z';
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, interface, mode, created_at, last_active_at)
     VALUES ('s1', 'shop', 'main', 'active', 'idle', 'rucher', 'server', ?, ?)`,
  ).run(at, at);
  db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, kind_def, started_at, updated_at)
     VALUES ('s1', 'cache', 't', 'discussing', 'research', '{}', ?, ?)`,
  ).run(at, at);
  db.prepare(
    "INSERT INTO discussions (agent_id, item, n, opened_at) VALUES (1, 'question', 1, ?)",
  ).run(at);
  db.prepare(
    "INSERT INTO discussion_turns (discussion_id, start_ref) VALUES (1, 'e1'), (1, 'e5')",
  ).run();
  migrate(db, 41);
  expect(schemaVersion(db)).toBe(41);
  expect(db.prepare('SELECT * FROM discussion_turns ORDER BY id').all()).toEqual([
    { id: 1, discussion_id: 1, start_ref: 'e1', ended_at: null },
    { id: 2, discussion_id: 1, start_ref: 'e5', ended_at: null },
  ]);
});
