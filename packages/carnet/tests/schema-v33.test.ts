import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

test('v33 keeps the main agent effort on the session', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 32);
  migrate(db, 33);
  expect(schemaVersion(db)).toBe(33);
  const columns = (db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]).map(
    (column) => column.name,
  );
  expect(columns).toContain('effort');
});
