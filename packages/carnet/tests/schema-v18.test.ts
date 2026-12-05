import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

const AT = '2026-11-01T00:00:00.000Z';

test('v18 adds sessions.summary and indexes the rows already there', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 17);
  db.exec(`
    INSERT INTO sessions (id, workspace, name, purpose, kind, status, created_at, last_active_at)
    VALUES ('s1', 'shop', 'shop-cache', 'Réseau cache', 'active', 'idle', '${AT}', '${AT}');
    INSERT INTO agents (id, session, name, task, status, kind, started_at, updated_at)
    VALUES (7, 's1', 'ring', 'Plan the hashing ring', 'answer', 'plan', '${AT}', '${AT}');
    INSERT INTO agent_questions (agent_id, n, text, recommendation)
    VALUES (7, 1, 'Which replication factor?', 'three');
    INSERT INTO events (session, at, type, agent, agent_id, note)
    VALUES ('s1', '${AT}', 'tested', 'ring', 7, 'warmup ok');
    INSERT INTO events (session, at, type) VALUES ('s1', '${AT}', 'session.started');
  `);
  migrate(db, 18);
  expect(schemaVersion(db)).toBe(18);
  expect(db.prepare('SELECT summary FROM sessions').get()).toEqual({ summary: null });
  const docs = db
    .prepare('SELECT source, key, session, agent_id FROM search_docs ORDER BY source, key')
    .all()
    .map((row) => ({ ...row }));
  expect(docs).toEqual([
    { source: 'agent', key: '7', session: 's1', agent_id: 7 },
    { source: 'event', key: '1', session: 's1', agent_id: 7 },
    { source: 'question', key: '7:1', session: 's1', agent_id: 7 },
    { source: 'session', key: 's1', session: 's1', agent_id: null },
  ]);
  const match = (word: string) =>
    (
      db
        .prepare('SELECT COUNT(*) AS count FROM search_index WHERE search_index MATCH ?')
        .get(word) as { count: number }
    ).count;
  expect(match('reseau')).toBe(1);
  expect(match('replication')).toBe(1);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});
