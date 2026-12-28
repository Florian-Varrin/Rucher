import { expect, test } from 'vite-plus/test';
import { migrate, schemaVersion } from '../src/index.ts';
import { addSession, databaseAt } from './jobs-helpers.ts';

test('v62 keeps a v61 database, with no session pinned', () => {
  const db = databaseAt(61);
  addSession(db, 's1');
  const session = () => ({ ...db.prepare('SELECT * FROM sessions').get() });
  const before = session();

  migrate(db, 62);

  expect(schemaVersion(db)).toBe(62);
  expect(session()).toEqual({ ...before, pinned_at: null, unpinned_at: null });
});
