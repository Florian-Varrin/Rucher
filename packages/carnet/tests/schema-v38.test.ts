import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

test('v38 gives a discussion its proposal and the start of its thread and its turns', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 37);
  const at = '2026-12-20T00:00:00.000Z';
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
  migrate(db, 38);
  expect(schemaVersion(db)).toBe(38);
  expect(db.prepare('SELECT proposal, started_at_ref FROM discussions').all()).toEqual([
    { proposal: null, started_at_ref: null },
  ]);
  db.prepare(
    `UPDATE discussions SET proposal = '{"answer":"ioredis"}', started_at_ref = 'e1'`,
  ).run();
  expect(
    db
      .prepare(
        "SELECT op, payload FROM changes WHERE entity = 'discussion' ORDER BY seq DESC LIMIT 1",
      )
      .get(),
  ).toEqual({
    op: 'update',
    payload: '{"agent":1,"item":"question","n":1,"settled":0}',
  });
  db.prepare("INSERT INTO discussion_turns (discussion_id, start_ref) VALUES (1, 'e1')").run();
  db.prepare('UPDATE discussions SET settled_at = ?').run(at);
  db.exec('DELETE FROM agents');
  expect(db.prepare('SELECT 1 FROM discussion_turns').all()).toEqual([]);
});
