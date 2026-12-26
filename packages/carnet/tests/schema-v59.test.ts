import { expect, test } from 'vite-plus/test';
import { migrate, schemaVersion } from '../src/index.ts';
import { addAgent, addSession, AT, databaseAt } from './jobs-helpers.ts';

const TYPED = JSON.stringify({ words: 'commit it', source: 'mission' });
const SAID = JSON.stringify({ words: 'commit it', source: 'message' });

function populated() {
  const db = databaseAt(58);
  addSession(db, 's1');
  for (const [id, handover] of [
    [1, TYPED],
    [2, SAID],
    [3, TYPED],
  ] as const) {
    db.prepare(
      `INSERT INTO jobs (id, session, title, handover, created_at, updated_at)
       VALUES (?, 's1', ?, ?, ?, ?)`,
    ).run(id, `Job ${id}`, handover, AT, AT);
    const agent = addAgent(db, 's1', `agent-${id}`);
    db.prepare('UPDATE agents SET job = ? WHERE id = ?').run(id, agent);
  }
  return db;
}

const jobs = (db: ReturnType<typeof populated>) =>
  db
    .prepare('SELECT * FROM jobs ORDER BY id')
    .all()
    .map((row) => ({ ...row }));
const handovers = (db: ReturnType<typeof populated>) => jobs(db).map((row) => row['handover']);

test('v59 changes no row', () => {
  const db = populated();
  const before = jobs(db);
  migrate(db, 59);
  expect(schemaVersion(db)).toBe(59);
  expect(jobs(db)).toEqual(before);
});

test('v59 drops typed words when their job closes or is done, and keeps the others', () => {
  const db = populated();
  migrate(db, 59);
  db.exec("UPDATE agents SET status = 'closed' WHERE job IN (1, 2)");
  expect(handovers(db)).toEqual([null, SAID, TYPED]);
  db.prepare(
    `INSERT INTO events (session, at, type, payload) VALUES ('s1', ?, 'job_done', '{"job":3}')`,
  ).run(AT);
  expect(handovers(db)).toEqual([null, SAID, null]);
});
