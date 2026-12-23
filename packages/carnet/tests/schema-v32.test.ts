import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';

test('v32 keeps an agent effort and a deferred fork on the row', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 31);
  migrate(db, 32);
  expect(schemaVersion(db)).toBe(32);
  const columns = (db.prepare('PRAGMA table_info(agents)').all() as { name: string }[]).map(
    (column) => column.name,
  );
  expect(columns).toEqual(expect.arrayContaining(['effort', 'deferred']));
});
