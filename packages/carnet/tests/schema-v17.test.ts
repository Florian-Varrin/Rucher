import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, migrations, schemaVersion } from '../src/index.ts';

const AT = '2026-11-01T00:00:00.000Z';
const LATER = '2026-11-02T00:00:00.000Z';

function v16Database(): DatabaseSync {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  for (const migration of migrations.slice(0, 16)) db.exec(migration);
  db.exec('PRAGMA user_version = 16');
  const session = db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, cwd, host, created_at, last_active_at)
     VALUES (?, 'shop', ?, 'active', 'idle', '/home', ?, ?, ?)`,
  );
  session.run('shop-1', 'auth', 'claude-code', AT, AT);
  session.run('shop-2', 'cart', 'other-host', AT, AT);
  const agent = db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, target, started_at, updated_at)
     VALUES (?, ?, 't', ?, ?, ?, ?, ?)`,
  );
  agent.run('shop-1', 'cache', 'answer', 'plan', null, LATER, LATER);
  agent.run('shop-1', 'auth-check', 'review', 'review', 'main', AT, AT);
  agent.run('shop-2', 'cache', 'closed', 'research', null, AT, AT);
  db.prepare(
    `INSERT INTO agent_questions (session, agent, n, text, recommendation)
     VALUES ('shop-1', 'cache', 1, 'TTL?', '5 min')`,
  ).run();
  db.prepare(
    `INSERT INTO review_findings (session, agent, n, severity, text, decision)
     VALUES ('shop-1', 'auth-check', 1, 'to_fix', 'x', 'fix')`,
  ).run();
  const event = db.prepare(
    "INSERT INTO events (session, at, type, agent) VALUES (?, ?, 'started', ?)",
  );
  // The first cache of shop-1 was deleted when its name was reused: its event predates the row.
  event.run('shop-1', AT, 'cache');
  event.run('shop-1', LATER, 'cache');
  event.run('shop-2', AT, 'cache');
  return db;
}

test('v17 gives agents ids and moves questions, findings and events onto them', () => {
  const db = v16Database();
  migrate(db, 17);
  expect(schemaVersion(db)).toBe(17);
  const agents = db
    .prepare('SELECT id, session, name, backend, context FROM agents ORDER BY id')
    .all();
  expect(agents).toEqual([
    { id: 1, session: 'shop-1', name: 'auth-check', backend: 'claude', context: 'cold' },
    { id: 2, session: 'shop-2', name: 'cache', backend: 'claude', context: null },
    { id: 3, session: 'shop-1', name: 'cache', backend: 'claude', context: 'fork' },
  ]);
  expect(db.prepare('SELECT agent_id, n, text FROM agent_questions').all()).toEqual([
    { agent_id: 3, n: 1, text: 'TTL?' },
  ]);
  expect(db.prepare('SELECT agent_id, n, decision FROM review_findings').all()).toEqual([
    { agent_id: 1, n: 1, decision: 'fix' },
  ]);
  expect(db.prepare('SELECT session, agent, agent_id FROM events ORDER BY id').all()).toEqual([
    { session: 'shop-1', agent: 'cache', agent_id: null },
    { session: 'shop-1', agent: 'cache', agent_id: 3 },
    { session: 'shop-2', agent: 'cache', agent_id: 2 },
  ]);
  expect(db.prepare('SELECT id, backend FROM sessions ORDER BY id').all()).toEqual([
    { id: 'shop-1', backend: 'claude' },
    { id: 'shop-2', backend: null },
  ]);
  expect(
    db
      .prepare(
        'SELECT kind_def, mission, attachments, produced, recommended_then FROM agents WHERE id = 3',
      )
      .get(),
  ).toEqual({
    kind_def: null,
    mission: null,
    attachments: null,
    produced: null,
    recommended_then: null,
  });
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

test('v17 keeps a name unique among open agents only, and checks kinds and decisions in code', () => {
  const db = v16Database();
  migrate(db, 17);
  const insert = db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, started_at, updated_at)
     VALUES ('shop-1', ?, 't', ?, ?, ?, ?)`,
  );
  insert.run('auth-check', 'closed', 'review', LATER, LATER);
  expect(() => insert.run('cache', 'running', 'plan', LATER, LATER)).toThrow(/UNIQUE/);
  insert.run('odd', 'running', 'free', LATER, LATER);
  db.prepare("UPDATE review_findings SET decision = 'deferred'").run();
  db.prepare("INSERT INTO events (session, at, type) VALUES ('shop-1', ?, 'later.type')").run(
    LATER,
  );
  db.prepare('DELETE FROM agents WHERE id = 3').run();
  expect(db.prepare('SELECT COUNT(*) AS n FROM agent_questions').get()).toEqual({ n: 0 });
  expect(db.prepare('SELECT agent_id FROM events WHERE id = 2').get()).toEqual({ agent_id: null });
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});
