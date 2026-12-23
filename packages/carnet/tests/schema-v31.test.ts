import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { V20_KIND_DEFS } from '../src/db/v20-kind-defs.ts';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

const SESSION = '0360889d-99c7-4c8f-8447-50ce30696e5a';
const AT = '2026-12-18T00:00:00.000Z';

function columns(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
    (column) => column.name,
  );
}

const changes = (db: DatabaseSync) =>
  (db.prepare('SELECT count(*) AS n FROM changes').get() as { n: number }).n;

test('v31 adds the decision journal and the main context queue, outside the changes feed', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 30);
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, created_at, last_active_at)
     VALUES (?, 'shop', 'shop', 'active', 'idle', ?, ?)`,
  ).run(SESSION, AT, AT);
  db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, kind_def, harness, started_at, updated_at)
     VALUES (?, 'fix', 'Fix the hook', 'running', 'implement', ?, 'claude-code', ?, ?)`,
  ).run(SESSION, JSON.stringify(V20_KIND_DEFS.implement), AT, AT);

  migrate(db, 31);
  expect(schemaVersion(db)).toBe(31);
  expect(columns(db, 'decisions')).toEqual([
    'id',
    'session',
    'agent_id',
    'usage',
    'level',
    'actor',
    'mode',
    'question',
    'answer',
    'action',
    'human_answer',
    'latency_ms',
    'at',
  ]);
  expect(columns(db, 'main_context')).toEqual([
    'id',
    'session',
    'kind',
    'agent_id',
    'data',
    'actor',
    'created_at',
    'delivered_at',
    'via',
  ]);

  const before = changes(db);
  db.prepare(
    `INSERT INTO decisions (session, agent_id, usage, level, actor, mode, question, action, at)
     VALUES (?, 1, 'permission', 1, 'rule', 'on', '{}', 'allow', ?)`,
  ).run(SESSION, AT);
  db.prepare(
    `INSERT INTO main_context (session, kind, agent_id, data, created_at)
     VALUES (?, 'agent.ended', 1, '{}', ?)`,
  ).run(SESSION, AT);
  expect(changes(db)).toBe(before);

  db.prepare('DELETE FROM agents WHERE id = 1').run();
  expect(db.prepare('SELECT agent_id FROM decisions').get()).toEqual({ agent_id: null });
  expect(db.prepare('SELECT agent_id FROM main_context').get()).toEqual({ agent_id: null });
  db.prepare('DELETE FROM events WHERE session = ?').run(SESSION);
  db.prepare('DELETE FROM sessions WHERE id = ?').run(SESSION);
  expect(db.prepare('SELECT count(*) AS n FROM decisions').get()).toEqual({ n: 0 });
  expect(db.prepare('SELECT count(*) AS n FROM main_context').get()).toEqual({ n: 0 });
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});
