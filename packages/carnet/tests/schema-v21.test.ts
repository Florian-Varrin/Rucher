import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

const AT = '2026-12-01T00:00:00.000Z';

test('v21 adds workflow runs, keeps agents, and follows sessions and agents on delete', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 20);
  db.exec(`
    INSERT INTO sessions (id, workspace, name, kind, status, created_at, last_active_at)
    VALUES ('s1', 'shop', 'shop-cart', 'active', 'idle', '${AT}', '${AT}');
    INSERT INTO agents (id, session, name, task, status, kind, kind_def, started_at, updated_at)
    VALUES (3, 's1', 'cart', 'Add a cart', 'review', 'research', '{"name":"research"}', '${AT}', '${AT}');
  `);
  migrate(db, 21);
  expect(schemaVersion(db)).toBe(21);
  expect(db.prepare('SELECT workflow_run, step_index FROM agents WHERE id = 3').get()).toEqual({
    workflow_run: null,
    step_index: null,
  });
  db.exec(`
    INSERT INTO workflow_runs (id, session, name, snapshot, step_index, agent_id, status, started_at, updated_at)
    VALUES (1, 's1', 'feature', '{}', 0, 3, 'running', '${AT}', '${AT}');
    UPDATE agents SET workflow_run = 1, step_index = 0 WHERE id = 3;
  `);
  expect(db.prepare('SELECT review_rounds FROM workflow_runs').get()).toEqual({ review_rounds: 0 });
  db.exec('DELETE FROM agents WHERE id = 3');
  expect(db.prepare('SELECT agent_id FROM workflow_runs').get()).toEqual({ agent_id: null });
  db.exec("DELETE FROM sessions WHERE id = 's1'");
  expect(db.prepare('SELECT count(*) AS n FROM workflow_runs').get()).toEqual({ n: 0 });
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});
