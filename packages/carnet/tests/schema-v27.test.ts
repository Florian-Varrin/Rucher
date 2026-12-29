import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { V20_KIND_DEFS } from '../src/db/v20-kind-defs.ts';
import { CHANGE_TRIGGER_NAMES, MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';
import { withoutLaterTriggers } from './later-triggers.ts';

const SESSION = '0360889d-99c7-4c8f-8447-50ce30696e5a';

const AT = '2026-12-08T00:00:00.000Z';
const SERVER = 'server-1';

function columns(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
    (row) => row.name,
  );
}

function names(db: DatabaseSync, type: string): string[] {
  return (
    db.prepare('SELECT name FROM sqlite_master WHERE type = ?').all(type) as { name: string }[]
  ).map((row) => row.name);
}

function v26Database(): DatabaseSync {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 26);
  const session = db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, host, host_pid, backend, model,
       backend_ref, plugin_version, profile_def, created_at, last_active_at)
     VALUES (?, 'shop', ?, 'active', 'idle', ?, ?, 'claude', 'opus', 'ref', '0.5.0', ?, ?, ?)`,
  );
  const profile = JSON.stringify({ run: { default: { backend: 'claude', model: 'opus' } } });
  session.run(SESSION, 'shop', 'claude-code', 42, profile, AT, AT);
  session.run(SERVER, 'shop-server', 'rucher', null, null, AT, AT);
  db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, kind_def, backend, backend_ref,
       host_agent_id, started_at, updated_at)
     VALUES (?, 'audit', 't', 'review', 'review', ?, 'claude', 'agent-ref', 'sub-1', ?, ?)`,
  ).run(SESSION, JSON.stringify(V20_KIND_DEFS.review), AT, AT);
  return db;
}

test('v27 names the harness and the interface, and gives each session its mode', () => {
  const db = v26Database();
  migrate(db, 27);
  expect(schemaVersion(db)).toBe(27);

  expect(columns(db, 'sessions')).toEqual(
    expect.arrayContaining([
      'harness',
      'harness_ref',
      'interface',
      'harness_pid',
      'mode',
      'attached_to',
    ]),
  );
  for (const gone of ['backend', 'backend_ref', 'host', 'host_pid', 'plugin_version'])
    expect(columns(db, 'sessions')).not.toContain(gone);
  expect(columns(db, 'agents')).toEqual(
    expect.arrayContaining(['harness', 'harness_ref', 'harness_agent_id']),
  );
  expect(columns(db, 'discussions')).toContain('harness_ref');

  expect(
    db
      .prepare(
        'SELECT id, interface, mode, harness, harness_pid, attached_to FROM sessions ORDER BY id',
      )
      .all(),
  ).toEqual([
    {
      id: SESSION,
      interface: 'claude-code',
      mode: 'interactive',
      harness: 'claude-code',
      harness_pid: 42,
      attached_to: null,
    },
    {
      id: SERVER,
      interface: 'rucher',
      mode: 'server',
      harness: 'claude-code',
      harness_pid: null,
      attached_to: null,
    },
  ]);
  const { profile_def } = db
    .prepare('SELECT profile_def FROM sessions WHERE id = ?')
    .get(SESSION) as { profile_def: string };
  expect(JSON.parse(profile_def)).toEqual({
    run: { default: { harness: 'claude-code', model: 'opus' } },
  });
  expect(db.prepare('SELECT harness, harness_ref, harness_agent_id FROM agents').get()).toEqual({
    harness: 'claude-code',
    harness_ref: 'agent-ref',
    harness_agent_id: 'sub-1',
  });

  expect(names(db, 'index')).toEqual(
    expect.arrayContaining(['sessions_harness_pid', 'agents_harness_agent_id']),
  );
  for (const gone of ['sessions_host_pid', 'agents_host_agent_id'])
    expect(names(db, 'index')).not.toContain(gone);
  expect(names(db, 'trigger')).toEqual(
    expect.arrayContaining(withoutLaterTriggers(CHANGE_TRIGGER_NAMES)),
  );
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

function sqlOf(db: DatabaseSync, type: string): Map<string, string> {
  const rows = db
    .prepare('SELECT name, sql FROM sqlite_master WHERE type = ? AND sql IS NOT NULL')
    .all(type) as { name: string; sql: string }[];
  return new Map(rows.map((row) => [row.name, row.sql]));
}

test('v27 rebuilds sessions with a checked mode, keeping its triggers, indexes and references', () => {
  const db = v26Database();
  const triggers = sqlOf(db, 'trigger');
  migrate(db, 27);
  expect(sqlOf(db, 'trigger')).toEqual(triggers);
  expect([...sqlOf(db, 'index').keys()]).toEqual(
    expect.arrayContaining(['sessions_workspace_status', 'sessions_workspace_name']),
  );
  for (const sql of sqlOf(db, 'table').values()) expect(sql).not.toContain('sessions_new');
  expect(() => db.prepare("UPDATE sessions SET mode = 'batch' WHERE id = ?").run(SESSION)).toThrow(
    /CHECK constraint failed/,
  );
  const updates = db.prepare(
    "SELECT count(*) AS n FROM changes WHERE entity = 'session' AND op = 'update'",
  );
  const before = (updates.get() as { n: number }).n;
  db.prepare("UPDATE sessions SET name = 'renamed' WHERE id = ?").run(SESSION);
  expect(updates.get()).toEqual({ n: before + 1 });
  expect(
    db.prepare("SELECT title FROM search_docs WHERE source = 'session' AND key = ?").get(SESSION),
  ).toEqual({ title: 'renamed' });
  expect(db.prepare('SELECT count(*) AS n FROM agents WHERE session = ?').get(SESSION)).toEqual({
    n: 1,
  });
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});
