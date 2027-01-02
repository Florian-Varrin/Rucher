import { expect, test } from 'vite-plus/test';
import { migrate, openJob, requireJob, schemaVersion, updateJob } from '../src/index.ts';
import { addAgent, addSession, AT, databaseAt, testContext } from './jobs-helpers.ts';

test('v74 gives jobs a destination and leaves every row as it was', () => {
  const db = databaseAt(73);
  addSession(db, 's1');
  const job = (title: string, state: string) =>
    Number(
      db
        .prepare(
          `INSERT INTO jobs (session, title, state, created_at, updated_at)
           VALUES ('s1', ?, ?, ?, ?)`,
        )
        .run(title, state, AT, AT).lastInsertRowid,
    );
  const open = job('Cache the cart', 'open');
  const closed = job('Fix the login', 'closed');
  const working = addAgent(db, 's1', 'cache');
  const done = addAgent(db, 's1', 'login', { status: 'closed' });
  db.prepare('UPDATE agents SET job = ? WHERE id = ?').run(open, working);
  db.prepare('UPDATE agents SET job = ? WHERE id = ?').run(closed, done);
  db.prepare(
    `INSERT INTO applies (agent_id, request, state, created_at, updated_at)
     VALUES (?, 1, 'applied', ?, ?)`,
  ).run(done, AT, AT);
  const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  const tables = ['sessions', 'jobs', 'agents', 'applies'];
  const before = Object.fromEntries(tables.map((table) => [table, rows(table)]));

  migrate(db, 74);

  expect(schemaVersion(db)).toBe(74);
  expect(Object.fromEntries(tables.map((table) => [table, rows(table)]))).toEqual({
    ...before,
    jobs: before.jobs!.map((row) => ({ ...row, destination: null })),
  });

  migrate(db);
  const ctx = testContext(db);
  const destination = { name: 'cart', repos: { 'shop-api': { files: 2 } } };
  expect(updateJob(ctx, 's1', open, { destination }).destination).toEqual(destination);
  expect(updateJob(ctx, 's1', open, { summary: 'Cached' }).destination).toEqual(destination);
  expect(requireJob(ctx, 's1', closed).destination).toBeNull();
  expect(updateJob(ctx, 's1', open, { destination: null }).destination).toBeNull();
  expect(openJob(ctx, 's1', 'Search', destination).destination).toEqual(destination);
});
