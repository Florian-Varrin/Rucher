import { expect, test } from 'vite-plus/test';
import {
  findSpecGiven,
  listSpecReads,
  migrate,
  putSpecGiven,
  schemaVersion,
} from '../src/index.ts';
import { databaseAt, testContext } from './jobs-helpers.ts';

test('v67 keeps the reads of a v66 database, none told, and takes what a session is given', () => {
  const db = databaseAt(66);
  const ctx = testContext(db);
  db.exec(
    `INSERT INTO sessions (id, name, status, created_at, last_active_at, mode, interface, workspace)
     VALUES ('s1', 'cart', 'idle', 'now', 'now', 'server', 'rucher', 'shop')`,
  );
  db.exec(
    `INSERT INTO spec_reads (session, folder, index_file, entry, hash, read_at)
     VALUES ('s1', '/spec', 'rucher-index.yaml', 'cart', 'abc', 'now')`,
  );

  migrate(db, 67);

  expect(schemaVersion(db)).toBe(67);
  expect(listSpecReads(ctx, 's1', null)).toEqual([
    expect.not.objectContaining({ told: expect.anything() }),
  ]);
  expect(findSpecGiven(ctx, 's1')).toBeUndefined();
  putSpecGiven(ctx, 's1', { '/spec': { cart: 'abc' } });
  expect(findSpecGiven(ctx, 's1')).toEqual({ '/spec': { cart: 'abc' } });
});
