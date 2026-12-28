import { expect, test } from 'vite-plus/test';
import { migrate, schemaVersion } from '../src/index.ts';
import { addSession, AT, databaseAt } from './jobs-helpers.ts';

test('v63 keeps a v62 database, and ends a permission where its job does', () => {
  const db = databaseAt(62);
  addSession(db, 's1');
  const job = (id: number) =>
    db
      .prepare(
        `INSERT INTO jobs (id, session, title, state, created_at, updated_at)
         VALUES (?, 's1', 'j' || ?, 'open', ?, ?)`,
      )
      .run(id, id, AT, AT);
  job(1);
  const rows = () => db.prepare('SELECT * FROM jobs').all();
  const before = rows();

  migrate(db, 63);

  expect(schemaVersion(db)).toBe(63);
  expect(rows()).toEqual(before);

  const give = (id: number, of: number | null) =>
    db
      .prepare(
        `INSERT INTO permissions (id, session, job, acts, words, message, created_at)
         VALUES (?, 's1', ?, '["commit"]', 'commit', 'm', ?)`,
      )
      .run(id, of, AT);
  const held = () =>
    db.prepare('SELECT id, job, ended FROM permissions ORDER BY id').all() as object[];
  give(1, 1);
  give(2, null);
  give(3, null);
  db.prepare("UPDATE permissions SET ended = 'cancelled' WHERE id = 3").run();
  job(2);
  job(3);
  db.prepare("UPDATE jobs SET state = 'closed' WHERE id = 1").run();

  expect(held()).toEqual([
    { id: 1, job: 1, ended: 'closed' },
    { id: 2, job: 2, ended: null },
    { id: 3, job: null, ended: 'cancelled' },
  ]);
  give(4, null);
  db.prepare("UPDATE sessions SET archived_at = ? WHERE id = 's1'").run(AT);
  expect(held().at(-1)).toEqual({ id: 4, job: null, ended: 'archived' });
  expect(held()[1]).toEqual({ id: 2, job: 2, ended: 'archived' });
});
