import { expect, test } from 'vite-plus/test';
import {
  addJobSteps,
  listJobs,
  listJobSteps,
  migrate,
  schemaVersion,
  updateJob,
  updateJobStep,
} from '../src/index.ts';
import { addAgent, addRun, addSession, AT, databaseAt, testContext } from './jobs-helpers.ts';

function populated() {
  const db = databaseAt(50);
  addSession(db, 's1');
  db.prepare(
    `INSERT INTO jobs (id, session, title, created_at, updated_at) VALUES (1, 's1', 'Cache', ?, ?)`,
  ).run(AT, AT);
  db.prepare(
    `INSERT INTO jobs (id, session, title, created_at, updated_at) VALUES (2, 's1', 'Chain', ?, ?)`,
  ).run(AT, AT);
  const agent = addAgent(db, 's1', 'cart');
  db.prepare('UPDATE agents SET job = 1 WHERE id = ?').run(agent);
  const run = addRun(db, 's1', 'looping');
  db.prepare('UPDATE workflow_runs SET job = 2 WHERE id = ?').run(run);
  return { db, agent, run };
}

const jobs = (db: ReturnType<typeof databaseAt>) =>
  db.prepare('SELECT id, title, owner, state FROM jobs ORDER BY id').all();
const close = (db: ReturnType<typeof databaseAt>, agent: number) =>
  db.prepare("UPDATE agents SET status = 'closed' WHERE id = ?").run(agent);
const step = (id: string) => ({
  id,
  title: id,
  kind: 'implement',
  brief: { goal: 'g', why: 'w', done: 'd' },
});

test('v51 leaves jobs, agents and running workflows as they were', () => {
  const { db, agent, run } = populated();
  const before = jobs(db);

  migrate(db, 51);

  expect(schemaVersion(db)).toBe(51);
  expect(jobs(db)).toEqual(before);
  expect(db.prepare('SELECT status, job FROM workflow_runs WHERE id = ?').get(run)).toEqual({
    status: 'looping',
    job: 2,
  });
  close(db, agent);
  db.prepare("UPDATE workflow_runs SET status = 'done' WHERE id = ?").run(run);
  expect(jobs(db).map((job) => job['state'])).toEqual(['closed', 'closed']);
  addAgent(db, 's1', 'next');
  db.prepare("UPDATE agents SET job = 1 WHERE name = 'next'").run();
  expect(jobs(db)[0]!['state']).toBe('open');
});

test('a job with steps left stays open when its last agent closes', () => {
  const { db, agent } = populated();
  migrate(db);
  const ctx = testContext(db);
  addJobSteps(ctx, 's1', 1, [step('a'), step('b')]);
  updateJobStep(ctx, 's1', 1, 'a', { status: 'applied', agentId: agent });
  close(db, agent);
  expect(listJobs(ctx, 's1')[0]!.state).toBe('open');

  updateJobStep(ctx, 's1', 1, 'b', { status: 'skipped' });
  expect(listJobs(ctx, 's1')[0]!.state).toBe('closed');
  addJobSteps(ctx, 's1', 1, [step('c')]);
  expect(listJobs(ctx, 's1')[0]!.state).toBe('open');
});

test('a step change tells of its job, and steps go with their agent or job', () => {
  const { db, agent } = populated();
  migrate(db);
  const ctx = testContext(db);
  addJobSteps(ctx, 's1', 1, [step('a')]);
  const last = () =>
    db.prepare("SELECT MAX(seq) AS seq FROM changes WHERE entity = 'job'").get()!['seq'] as number;
  const seq = last();
  updateJobStep(ctx, 's1', 1, 'a', { status: 'running', agentId: agent });
  expect(last()).toBeGreaterThan(seq);

  db.prepare('DELETE FROM agents WHERE id = ?').run(agent);
  expect(listJobSteps(ctx, 1)[0]!.agentId).toBeNull();
  updateJob(ctx, 's1', 1, { summary: 'Done', deliver: { level: 'commit', target: 'main' } });
  expect(listJobs(ctx, 's1')[0]).toMatchObject({
    owner: 'session',
    summary: 'Done',
    deliver: { level: 'commit', target: 'main' },
  });
  db.prepare('DELETE FROM jobs WHERE id = 1').run();
  expect(listJobSteps(ctx, 1)).toEqual([]);
});

test('steps are added all or none, each refusal naming its step, field and reason', () => {
  const { db } = populated();
  migrate(db);
  const ctx = testContext(db);
  expect(() => addJobSteps(ctx, 's1', 1, [step('a'), { ...step('b'), title: '' }])).toThrow(
    'b title: must not be empty',
  );
  expect(listJobSteps(ctx, 1)).toEqual([]);
  addJobSteps(ctx, 's1', 1, [step('a')]);
  expect(() => addJobSteps(ctx, 's1', 1, [step('a')])).toThrow('a id: is used twice');
});
