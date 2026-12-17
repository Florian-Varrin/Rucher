import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { V20_KIND_DEFS } from '../src/db/v20-kind-defs.ts';
import { V22_CHANGE_SOURCES } from '../src/db/v22-change-sources.ts';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';
import { SESSION } from './helpers.ts';

const AT = '2026-12-06T00:00:00.000Z';

function count(db: DatabaseSync, table: string): number {
  return (db.prepare(`SELECT count(*) AS c FROM ${table}`).get() as { c: number }).c;
}

test('v25 keeps a populated v24 database and adds discussions', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 24);
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, created_at, last_active_at)
     VALUES (?, 'shop', 'shop', 'active', 'idle', ?, ?)`,
  ).run(SESSION, AT, AT);
  const insert = db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, kind_def, started_at, updated_at)
     VALUES (?, ?, 't', ?, ?, ?, ?, ?)`,
  );
  insert.run(SESSION, 'cart', 'answer', 'plan', JSON.stringify(V20_KIND_DEFS.plan), AT, AT);
  insert.run(SESSION, 'audit', 'review', 'review', JSON.stringify(V20_KIND_DEFS.review), AT, AT);
  const id = (name: string) =>
    (db.prepare('SELECT id FROM agents WHERE name = ?').get(name) as { id: number }).id;
  db.prepare(
    `INSERT INTO agent_questions (agent_id, n, text, recommendation) VALUES (?, 1, 'Which?', 'a')`,
  ).run(id('cart'));
  const finding = db.prepare(
    `INSERT INTO review_findings (agent_id, n, severity, text, decision) VALUES (?, ?, 'to_fix', 'x', ?)`,
  );
  finding.run(id('audit'), 1, null);
  finding.run(id('audit'), 2, 'fix');

  migrate(db, 25);
  expect(schemaVersion(db)).toBe(25);
  expect(count(db, 'agents')).toBe(2);
  expect(count(db, 'agent_questions')).toBe(1);
  expect(count(db, 'review_findings')).toBe(2);
  expect(count(db, 'discussions')).toBe(0);
  const deferred = db
    .prepare('SELECT DISTINCT deferred_this_round AS d FROM review_findings')
    .all() as { d: number }[];
  expect(deferred).toEqual([{ d: 0 }]);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  const triggers = (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]
  ).map((row) => row.name);
  expect(triggers).toEqual(
    expect.arrayContaining(V22_CHANGE_SOURCES.map((source) => `${source.table}_changes_insert`)),
  );

  const open = db.prepare(
    `INSERT INTO discussions (agent_id, item, n, opened_at) VALUES (?, 'finding', 1, ?)`,
  );
  open.run(id('audit'), AT);
  expect(() => open.run(id('audit'), AT)).toThrow(/UNIQUE/);
  db.prepare('UPDATE discussions SET settled_at = ?').run(AT);
  open.run(id('audit'), AT);
  expect(count(db, 'discussions')).toBe(2);
});
