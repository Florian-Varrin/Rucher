import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { V20_KIND_DEFS } from '../src/db/v20-kind-defs.ts';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

const SESSION = '0360889d-99c7-4c8f-8447-50ce30696e5a';
const AT = '2026-12-17T00:00:00.000Z';

test('v28 renames the cursor harness grok-build in agents, sessions, profiles and runs', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 27);
  const profile = JSON.stringify({ run: { kinds: { review: { harness: 'cursor', model: 'g' } } } });
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, harness, profile_def, created_at,
       last_active_at)
     VALUES (?, 'shop', 'shop', 'active', 'idle', 'cursor', ?, ?, ?)`,
  ).run(SESSION, profile, AT, AT);
  db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, kind_def, harness, started_at, updated_at)
     VALUES (?, 'audit', 't', 'review', 'review', ?, 'cursor', ?, ?)`,
  ).run(SESSION, JSON.stringify(V20_KIND_DEFS.review), AT, AT);
  db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, kind_def, harness, started_at, updated_at)
     VALUES (?, 'fix', 't', 'running', 'implement', ?, 'claude-code', ?, ?)`,
  ).run(SESSION, JSON.stringify(V20_KIND_DEFS.implement), AT, AT);

  migrate(db, 28);
  expect(schemaVersion(db)).toBe(28);

  const agents = db.prepare('SELECT name, harness FROM agents ORDER BY name').all();
  expect(agents).toEqual([
    { name: 'audit', harness: 'grok-build' },
    { name: 'fix', harness: 'claude-code' },
  ]);
  const session = db.prepare('SELECT harness, profile_def FROM sessions').get() as {
    harness: string;
    profile_def: string;
  };
  expect(session.harness).toBe('grok-build');
  expect(JSON.parse(session.profile_def).run.kinds.review.harness).toBe('grok-build');
});
