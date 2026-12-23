import { expect, test } from 'vite-plus/test';
import {
  archiveSessionRow,
  archiveWorkspaceSessions,
  createRun,
  listJobs,
  mergeSessions,
  migrate,
  openJob,
  requireJob,
  schemaVersion,
  startAgent,
  V20_KIND_DEFS,
} from '../src/index.ts';
import { addAgent, addRun, addSession, AT, databaseAt, testContext } from './jobs-helpers.ts';

test('v43 gives the open families a job: a run, a target chain, not a closed one', () => {
  const db = databaseAt(42);
  addSession(db, 's1');
  addSession(db, 's2');
  const run = addRun(db, 's1');
  addAgent(db, 's1', 'plan', { run, task: 'Cache the cart', status: 'closed' });
  addAgent(db, 's1', 'cart', { run });
  addAgent(db, 's1', 'cart-check', { target: 'cart', status: 'review' });
  addAgent(db, 's1', 'login', { task: 'Fix the login', status: 'closed' });
  addAgent(db, 's1', 'login-check', { target: 'login' });
  addAgent(db, 's1', 'login-again', { target: 'login-check', status: 'closed' });
  addAgent(db, 's1', 'search', { task: '' });
  addAgent(db, 's1', 'video_search-bar', { task: 'A much too long task to read as a title' });
  addAgent(db, 's1', 'range', { target: 'main:HEAD~1' });
  addAgent(db, 's1', 'ping', { target: 'pong' });
  addAgent(db, 's1', 'pong', { target: 'ping' });
  const closedRun = addRun(db, 's1', 'done');
  addAgent(db, 's1', 'old', { run: closedRun, status: 'closed' });
  addAgent(db, 's1', 'old-check', { target: 'old', status: 'closed' });
  addAgent(db, 's2', 'done', { status: 'closed' });

  migrate(db, 43);

  expect(schemaVersion(db)).toBe(43);
  expect(
    db
      .prepare(
        `SELECT a.name, j.title, j.state, j.session FROM agents a
         LEFT JOIN jobs j ON j.id = a.job ORDER BY a.id`,
      )
      .all()
      .map((row) => Object.values(row)),
  ).toEqual([
    ['plan', 'Plan', 'open', 's1'],
    ['cart', 'Plan', 'open', 's1'],
    ['cart-check', 'Plan', 'open', 's1'],
    ['login', 'Login', 'open', 's1'],
    ['login-check', 'Login', 'open', 's1'],
    ['login-again', 'Login', 'open', 's1'],
    ['search', 'Search', 'open', 's1'],
    ['video_search-bar', 'Video search bar', 'open', 's1'],
    ['range', 'Range', 'open', 's1'],
    ['ping', 'Ping', 'open', 's1'],
    ['pong', 'Pong', 'open', 's1'],
    ['old', null, null, null],
    ['old-check', null, null, null],
    ['done', null, null, null],
  ]);
  expect(db.prepare('SELECT COUNT(*) AS total FROM jobs').get()).toEqual({ total: 7 });
  expect(
    db.prepare('SELECT id, job IS NOT NULL AS job FROM workflow_runs ORDER BY id').all(),
  ).toEqual([
    { id: run, job: 1 },
    { id: closedRun, job: 0 },
  ]);
  expect(db.prepare("SELECT name FROM sqlite_temp_master WHERE name LIKE 'job_%'").all()).toEqual(
    [],
  );
});

const SPAWN = JSON.stringify({
  name: 'feature',
  layer: 'inline',
  steps: [{ kind: 'plan' }, { kind: 'implement', via: 'spawn' }],
  notes: '',
});

function hold(db: ReturnType<typeof databaseAt>, run: number, agent: number): void {
  db.prepare('UPDATE workflow_runs SET agent_id = ? WHERE id = ?').run(agent, run);
}

test('v43 leaves a running run whose closed agent has no spawn after it', () => {
  const db = databaseAt(42);
  addSession(db, 's1');
  const run = addRun(db, 's1');
  hold(db, run, addAgent(db, 's1', 'plan', { run, task: 'Cache the cart', status: 'closed' }));

  migrate(db, 43);

  expect(schemaVersion(db)).toBe(43);
  expect(db.prepare('SELECT status, job FROM workflow_runs WHERE id = ?').get(run)).toEqual({
    status: 'left',
    job: null,
  });
  expect(db.prepare('SELECT COUNT(*) AS total FROM jobs').get()).toEqual({ total: 0 });
});

test('v43 gives a job to a running run waiting on its next spawn', () => {
  const db = databaseAt(42);
  addSession(db, 's1');
  const run = addRun(db, 's1');
  db.prepare('UPDATE workflow_runs SET snapshot = ? WHERE id = ?').run(SPAWN, run);
  hold(db, run, addAgent(db, 's1', 'plan', { run, task: 'Cache the cart', status: 'closed' }));

  migrate(db, 43);

  expect(
    db.prepare('SELECT status, job IS NOT NULL AS job FROM workflow_runs WHERE id = ?').get(run),
  ).toEqual({ status: 'running', job: 1 });
  expect(
    db.prepare("SELECT name, job IS NOT NULL AS job FROM agents WHERE name = 'plan'").get(),
  ).toEqual({ name: 'plan', job: 1 });
  expect(db.prepare('SELECT title, state FROM jobs').all()).toEqual([
    { title: 'Plan', state: 'open' },
  ]);
});

test('v43 leaves the running runs of an archived session', () => {
  const db = databaseAt(42);
  addSession(db, 's1');
  db.prepare("UPDATE sessions SET archived_at = ? WHERE id = 's1'").run(AT);
  const run = addRun(db, 's1');
  db.prepare('UPDATE workflow_runs SET snapshot = ? WHERE id = ?').run(SPAWN, run);
  hold(db, run, addAgent(db, 's1', 'plan', { run, status: 'closed' }));

  migrate(db, 43);

  expect(db.prepare('SELECT status, job FROM workflow_runs WHERE id = ?').get(run)).toEqual({
    status: 'left',
    job: null,
  });
});

function jobStates(db: ReturnType<typeof databaseAt>): string[] {
  return db
    .prepare('SELECT state FROM jobs ORDER BY id')
    .all()
    .map((row) => String(row.state));
}

test('a job closes with its last agent and run, and reopens with a new one', () => {
  const db = databaseAt();
  addSession(db, 's1');
  const ctx = testContext(db);
  const job = openJob(ctx, 's1', 'Cache the cart').id;
  const run = addRun(db, 's1');
  db.prepare('UPDATE workflow_runs SET job = ?').run(job);
  const first = addAgent(db, 's1', 'cart', { run });
  db.prepare('UPDATE agents SET job = ? WHERE id = ?').run(job, first);

  db.prepare("UPDATE agents SET status = 'closed'").run();
  expect(jobStates(db)).toEqual(['open']);
  db.prepare("UPDATE workflow_runs SET status = 'done'").run();
  expect(jobStates(db)).toEqual(['closed']);

  db.prepare(
    `INSERT INTO agents (session, name, status, kind, kind_def, job, started_at, updated_at)
     VALUES ('s1', 'cart-2', 'running', 'implement', '{}', ?, 'x', 'x')`,
  ).run(job);
  expect(jobStates(db)).toEqual(['open']);
  db.prepare("UPDATE agents SET status = 'closed'").run();
  expect(jobStates(db)).toEqual(['closed']);
  db.prepare("UPDATE agents SET status = 'running' WHERE id = ?").run(first);
  expect(jobStates(db)).toEqual(['open']);

  const other = openJob(ctx, 's1', 'Fix the login').id;
  db.prepare('UPDATE agents SET job = ? WHERE id = ?').run(other, first);
  expect(jobStates(db)).toEqual(['closed', 'open']);
});

test('a job change reaches the feed', () => {
  const db = databaseAt();
  addSession(db, 's1');
  openJob(testContext(db), 's1', 'Cache the cart');
  expect(
    db.prepare("SELECT session, workspace, op, payload FROM changes WHERE entity = 'job'").all(),
  ).toEqual([{ session: 's1', workspace: 'shop', op: 'insert', payload: '{"state":"open"}' }]);
});

test('an agent and a run take a job of their own session only', () => {
  const db = databaseAt();
  addSession(db, 's1');
  addSession(db, 's2');
  const ctx = testContext(db);
  const job = openJob(ctx, 's1', ' Cache the cart ');
  expect(job).toMatchObject({ title: 'Cache the cart', state: 'open', owner: 'session' });
  const start = (session: string, id: number) =>
    startAgent(ctx, session, {
      name: 'cart',
      task: 't',
      kind: 'research',
      kindDef: V20_KIND_DEFS.research as Record<string, unknown>,
      job: id,
    });
  expect(start('s1', job.id).job).toBe(job.id);
  const unknown = expect.objectContaining({ code: 'JOB_NOT_FOUND' });
  expect(() => start('s2', job.id)).toThrowError(unknown);
  expect(() => requireJob(ctx, 's1', 99)).toThrowError(unknown);
  expect(listJobs(ctx, 's1', 'closed')).toEqual([]);
  expect(listJobs(ctx, 's1', 'open').map((open) => open.id)).toEqual([job.id]);
  db.prepare("UPDATE jobs SET state = 'closed' WHERE id = ?").run(job.id);
  expect(() =>
    startAgent(ctx, 's1', {
      name: 'cart-again',
      task: 't',
      kind: 'research',
      kindDef: V20_KIND_DEFS.research as Record<string, unknown>,
      job: job.id,
    }),
  ).toThrowError(unknown);
  expect(() => createRun(ctx, 's1', { name: 'x' } as never, 0, job.id)).toThrowError(unknown);
});

test.each([
  ['an archive', (db: ReturnType<typeof databaseAt>) => archiveSessionRow(testContext(db), 's1')],
  [
    'a workspace removal',
    (db: ReturnType<typeof databaseAt>) => archiveWorkspaceSessions(db, 'shop', AT),
  ],
  [
    'a merge collision',
    (db: ReturnType<typeof databaseAt>) => mergeSessions(testContext(db), 's1', 's2'),
  ],
])('%s leaves the runs of the agents it closes, and closes their job', (_, close) => {
  const db = databaseAt();
  addSession(db, 's1');
  addSession(db, 's2');
  const ctx = testContext(db);
  const job = openJob(ctx, 's1', 'Cache the cart').id;
  const hold = (status: string, agent: string) => {
    const run = addRun(db, 's1', status);
    const id = addAgent(db, 's1', agent, { run });
    db.prepare('UPDATE agents SET job = ? WHERE id = ?').run(job, id);
    db.prepare('UPDATE workflow_runs SET job = ?, agent_id = ? WHERE id = ?').run(job, id, run);
  };
  hold('running', 'cart');
  hold('looping', 'login');
  addAgent(db, 's2', 'cart');
  addAgent(db, 's2', 'login');

  close(db);

  expect(db.prepare('SELECT status FROM workflow_runs ORDER BY id').all()).toEqual([
    { status: 'left' },
    { status: 'left' },
  ]);
  expect(db.prepare('SELECT state FROM jobs').all()).toEqual([{ state: 'closed' }]);
});
