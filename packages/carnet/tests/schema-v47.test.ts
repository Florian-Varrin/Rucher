import { expect, test } from 'vite-plus/test';
import { migrate, schemaVersion } from '../src/index.ts';
import { addAgent, addRun, addSession, AT, databaseAt } from './jobs-helpers.ts';

const SPAWN = JSON.stringify({
  name: 'feature',
  layer: 'inline',
  steps: [{ kind: 'plan' }, { kind: 'implement', via: 'spawn' }],
  notes: '',
});

function hold(db: ReturnType<typeof databaseAt>, run: number, agent: number): void {
  db.prepare('UPDATE workflow_runs SET agent_id = ? WHERE id = ?').run(agent, run);
}

test('v47 leaves a jobless run whose closed agent has no spawn after it', () => {
  const db = databaseAt(46);
  addSession(db, 's1');
  const run = addRun(db, 's1');
  hold(db, run, addAgent(db, 's1', 'plan', { run, task: 'Cache the cart', status: 'closed' }));

  migrate(db, 47);

  expect(schemaVersion(db)).toBe(47);
  expect(db.prepare('SELECT status, job FROM workflow_runs WHERE id = ?').get(run)).toEqual({
    status: 'left',
    job: null,
  });
  expect(db.prepare('SELECT COUNT(*) AS total FROM jobs').get()).toEqual({ total: 0 });
  expect(db.prepare("SELECT name FROM sqlite_temp_master WHERE name LIKE 'job_%'").all()).toEqual(
    [],
  );
});

test('v47 gives a job to a running run waiting on its next spawn', () => {
  const db = databaseAt(46);
  addSession(db, 's1');
  const run = addRun(db, 's1');
  db.prepare('UPDATE workflow_runs SET snapshot = ? WHERE id = ?').run(SPAWN, run);
  hold(db, run, addAgent(db, 's1', 'plan', { run, task: 'Cache the cart', status: 'closed' }));

  migrate(db, 47);

  expect(schemaVersion(db)).toBe(47);
  expect(
    db.prepare('SELECT status, job IS NOT NULL AS job FROM workflow_runs WHERE id = ?').get(run),
  ).toEqual({ status: 'running', job: 1 });
  expect(
    db.prepare("SELECT name, job IS NOT NULL AS job FROM agents WHERE name = 'plan'").get(),
  ).toEqual({ name: 'plan', job: 1 });
  expect(db.prepare('SELECT title, state FROM jobs').all()).toEqual([
    { title: 'Plan', state: 'open' },
  ]);
  expect(db.prepare("SELECT name FROM sqlite_temp_master WHERE name LIKE 'job_%'").all()).toEqual(
    [],
  );
});

test('v47 leaves the jobless runs of an archived session', () => {
  const db = databaseAt(46);
  addSession(db, 's1');
  db.prepare("UPDATE sessions SET archived_at = ? WHERE id = 's1'").run(AT);
  const run = addRun(db, 's1');
  db.prepare('UPDATE workflow_runs SET snapshot = ? WHERE id = ?').run(SPAWN, run);
  hold(db, run, addAgent(db, 's1', 'plan', { run, status: 'closed' }));

  migrate(db, 47);

  expect(db.prepare('SELECT status, job FROM workflow_runs WHERE id = ?').get(run)).toEqual({
    status: 'left',
    job: null,
  });
});

test('v47 attaches a jobless run to the job its later agent already has', () => {
  const db = databaseAt(46);
  addSession(db, 's1');
  const run = addRun(db, 's1');
  db.prepare('UPDATE workflow_runs SET snapshot = ? WHERE id = ?').run(SPAWN, run);
  hold(db, run, addAgent(db, 's1', 'plan', { run, status: 'closed' }));
  db.prepare(
    `INSERT INTO jobs (session, title, created_at, updated_at)
     VALUES ('s1', 'Cache the cart', 'x', 'x')`,
  ).run();
  const job = Number((db.prepare('SELECT id FROM jobs').get() as { id: number }).id);
  const next = addAgent(db, 's1', 'cart', { run });
  db.prepare('UPDATE agents SET job = ? WHERE id = ?').run(job, next);
  db.prepare('UPDATE workflow_runs SET agent_id = ? WHERE id = ?').run(next, run);

  migrate(db, 47);

  expect(db.prepare('SELECT job FROM workflow_runs WHERE id = ?').get(run)).toEqual({ job });
  expect(db.prepare("SELECT job FROM agents WHERE name = 'plan'").get()).toEqual({ job });
  expect(db.prepare('SELECT COUNT(*) AS total FROM jobs').get()).toEqual({ total: 1 });
});
