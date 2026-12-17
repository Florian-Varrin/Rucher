import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, schemaVersion, SEARCH_TRIGGER_NAMES } from '../src/index.ts';

const AT = '2026-11-01T00:00:00.000Z';

function v19Database(): DatabaseSync {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 19);
  db.exec(`
    INSERT INTO sessions (id, workspace, name, kind, status, created_at, last_active_at)
    VALUES ('s1', 'shop', 'shop-cache', 'active', 'idle', '${AT}', '${AT}');
    INSERT INTO agents (id, session, name, task, status, kind, started_at, updated_at, worktree)
    VALUES (3, 's1', 'ring', 'Hash the ring', 'apply', 'implement', '${AT}', '${AT}', '/w/ring');
    INSERT INTO agents (id, session, name, task, status, kind, started_at, updated_at)
    VALUES (4, 's1', 'ring-check', 'review ring', 'closed', 'review', '${AT}', '${AT}');
    INSERT INTO agents (id, session, name, task, status, kind, kind_def, started_at, updated_at)
    VALUES (5, 's1', 'cache', 'Why so slow', 'review', 'research', '{"name":"mine"}', '${AT}', '${AT}');
    INSERT INTO agent_questions (agent_id, n, text, recommendation) VALUES (3, 1, 'TTL?', '5 min');
    INSERT INTO review_findings (agent_id, n, severity, text) VALUES (4, 1, 'to_fix', 'leak');
    INSERT INTO events (session, at, type, agent, agent_id) VALUES ('s1', '${AT}', 'started', 'ring', 3);
  `);
  return db;
}

test('v20 gives every agent the built-in definition of its kind and makes kind_def required', () => {
  const db = v19Database();
  migrate(db, 20);
  expect(schemaVersion(db)).toBe(20);
  const definitions = Object.fromEntries(
    (db.prepare('SELECT id, kind_def FROM agents').all() as { id: number; kind_def: string }[]).map(
      (row) => [row.id, JSON.parse(row.kind_def) as Record<string, unknown>],
    ),
  );
  expect(definitions[3]).toMatchObject({
    name: 'implement',
    layer: 'built-in',
    access: ['worktree'],
    then: ['apply', 'spawn review'],
  });
  expect(String(definitions[3]?.contract)).toContain('implement the task in your worktree');
  expect(definitions[4]).toMatchObject({ name: 'review', mode: 'cold', target: 'required' });
  expect(definitions[5]).toEqual({ name: 'mine' });
  expect(db.prepare('SELECT worktree FROM agents WHERE id = 3').get()).toEqual({
    worktree: '/w/ring',
  });
  expect(() =>
    db
      .prepare(
        `INSERT INTO agents (session, name, status, kind, started_at, updated_at)
         VALUES ('s1', 'x', 'running', 'plan', ?, ?)`,
      )
      .run(AT, AT),
  ).toThrow(/NOT NULL/);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(db.prepare('SELECT count(*) AS n FROM agent_questions').get()).toEqual({ n: 1 });
  expect(db.prepare('SELECT count(*) AS n FROM review_findings').get()).toEqual({ n: 1 });
});

test('v20 keeps search following agents', () => {
  const db = v19Database();
  migrate(db, 20);
  const triggers = (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]
  ).map((row) => row.name);
  expect(triggers).toEqual(expect.arrayContaining([...SEARCH_TRIGGER_NAMES]));
  db.prepare("UPDATE agents SET task = 'Shard the ring' WHERE id = 3").run();
  expect(
    db.prepare("SELECT body FROM search_docs WHERE source = 'agent' AND key = '3'").get(),
  ).toEqual({ body: 'Shard the ring' });
});

test('v20 refuses agents of a kind with no built-in definition', () => {
  const db = v19Database();
  db.exec(`INSERT INTO agents (session, name, status, kind, started_at, updated_at)
    VALUES ('s1', 'odd', 'running', 'analyze', '${AT}', '${AT}')`);
  expect(() => migrate(db, 20)).toThrow(/no built-in one: analyze/);
  expect(schemaVersion(db)).toBe(19);
});
