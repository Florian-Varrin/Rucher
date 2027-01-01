import { expect, test } from 'vite-plus/test';
import { addJobSteps, confirmedSteps, migrate, schemaVersion } from '../src/index.ts';
import { addSession, databaseAt, testContext } from './jobs-helpers.ts';

const step = (id: string) => ({
  id,
  title: id,
  kind: 'research',
  brief: { goal: 'g', why: 'w', done: 'd' },
});

test('v61 keeps a v60 database, and takes the steps of its approved plans as confirmed', () => {
  const db = databaseAt(60);
  addSession(db, 's1');
  const ctx = testContext(db);
  const at = '2026-12-01T00:00:00.000Z';
  const job = Number(
    db
      .prepare("INSERT INTO jobs (session, title, created_at, updated_at) VALUES ('s1', ?, ?, ?)")
      .run('Cache', at, at).lastInsertRowid,
  );
  addJobSteps(ctx, 's1', job, [step('s1'), step('s2'), step('s3')]);
  // As approved steps are; the third was added without a plan.
  db.exec("UPDATE job_steps SET preset_def = '{}', kind_def = '{}' WHERE id <> 's3'");
  const session = () => ({ ...db.prepare('SELECT * FROM sessions').get() });
  const before = session();

  migrate(db, 61);

  expect(schemaVersion(db)).toBe(61);
  expect(session()).toEqual({ ...before, detach_asked_at: null });
  expect([...confirmedSteps(ctx, 's1', job)].toSorted()).toEqual(['s1', 's2']);
});
