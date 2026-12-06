import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

const AT = '2026-11-01T00:00:00.000Z';

test('v23 puts workflow runs in the changes feed', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 22);
  db.exec(`
    DROP TRIGGER IF EXISTS workflow_runs_changes_insert;
    DROP TRIGGER IF EXISTS workflow_runs_changes_update;
    DROP TRIGGER IF EXISTS workflow_runs_changes_delete;
    INSERT INTO sessions (id, workspace, name, kind, status, created_at, last_active_at)
    VALUES ('s1', 'shop', 'shop-cache', 'active', 'idle', '${AT}', '${AT}');
    INSERT INTO workflow_runs (id, session, name, snapshot, step_index, status, started_at, updated_at)
    VALUES (4, 's1', 'feature', '{}', 0, 'running', '${AT}', '${AT}');
  `);
  migrate(db, 23);
  expect(schemaVersion(db)).toBe(23);
  db.prepare("UPDATE workflow_runs SET status = 'looping', step_index = 2 WHERE id = 4").run();
  db.prepare('DELETE FROM workflow_runs WHERE id = 4').run();
  expect(
    db
      .prepare(
        'SELECT workspace, session, entity, id, op, payload FROM changes WHERE entity = ? ORDER BY seq',
      )
      .all('workflow_run'),
  ).toEqual([
    {
      workspace: 'shop',
      session: 's1',
      entity: 'workflow_run',
      id: '4',
      op: 'update',
      payload: '{"status":"looping","step":2}',
    },
    {
      workspace: 'shop',
      session: 's1',
      entity: 'workflow_run',
      id: '4',
      op: 'delete',
      payload: null,
    },
  ]);
});
