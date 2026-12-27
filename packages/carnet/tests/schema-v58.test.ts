import type { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { migrate, schemaVersion } from '../src/index.ts';
import { addAgent, addRun, addSession, AT, databaseAt } from './jobs-helpers.ts';

type Row = Record<string, unknown>;

const tablesOf = (db: DatabaseSync) =>
  db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'search_index%'
         AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    )
    .all()
    .map((row) => String(row['name']));

const everyRow = (db: DatabaseSync) =>
  Object.fromEntries(
    tablesOf(db).map((table) => [
      table,
      db
        .prepare(`SELECT * FROM "${table}" ORDER BY rowid`)
        .all()
        .map((row) => ({ ...row }) as Row),
    ]),
  );

const schema = (db: DatabaseSync) =>
  db
    .prepare('SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name')
    .all()
    .map((row) => ({ ...row }) as Row);

function expectSound(db: DatabaseSync): void {
  expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
  expect(db.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  db.prepare("INSERT INTO search_index (search_index) VALUES ('integrity-check')").run();
}

const STEPS = JSON.stringify({
  steps: [{ kind: 'implement' }, { kind: 'review' }, { kind: 'implement' }],
});

// Job by job: 1 running with an open agent, 2 looping on a closed target, 3 looping with its
// reviewer waiting, 4 with a planned step left, 5 with a proposed launch, 6 with no agent left
// at all, 7 finished, 8 left. Then runs without a job, and jobs a launch waits for without giving
// their number: 9 by target, 10 by attachment, 11 by title, 12 by the request, 13 by a former name.
function populated() {
  const db = databaseAt(57);
  addSession(db, 's1');
  addSession(db, 's2');
  const job = (id: number, session = 's1') =>
    db
      .prepare(
        'INSERT INTO jobs (id, session, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, session, `Job ${id}`, AT, AT);
  const run = (id: number | null, status: string, session = 's1', step = 0) => {
    const made = addRun(db, session, status);
    db.prepare('UPDATE workflow_runs SET job = ?, snapshot = ?, step_index = ? WHERE id = ?').run(
      id,
      STEPS,
      step,
      made,
    );
    return made;
  };
  const agent = (
    name: string,
    jobId: number | null,
    runId: number,
    fields: { status?: string; target?: string; blockedOn?: string; session?: string } = {},
  ) => {
    const id = addAgent(db, fields.session ?? 's1', name, { ...fields, run: runId });
    db.prepare(
      'UPDATE agents SET job = ?, step_index = 0, blocked_on = ?, report_path = ? WHERE id = ?',
    ).run(jobId, fields.blockedOn ?? null, `/r/${name}.md`, id);
    db.prepare(
      `INSERT INTO events (session, at, type, agent, agent_id, note) VALUES (?, ?, 'started', ?, ?, 'go')`,
    ).run(fields.session ?? 's1', AT, name, id);
    return id;
  };
  for (const id of [1, 2, 3, 4, 5, 6, 7]) job(id);
  job(8, 's2');

  const running = run(1, 'running');
  agent('cart', 1, running, { status: 'apply' });
  const closedTarget = run(2, 'looping', 's1', 1);
  agent('login', 2, closedTarget, { status: 'closed' });
  agent('login-check', 2, closedTarget, { status: 'closed', target: 'login' });
  const looping = run(3, 'looping', 's1', 1);
  agent('search', 3, looping);
  const check = agent('search-check', 3, looping, { target: 'search', blockedOn: 'search' });
  db.prepare('UPDATE workflow_runs SET agent_id = ? WHERE id = ?').run(check, looping);
  db.prepare(
    `INSERT INTO review_findings (agent_id, n, severity, text, decision)
     VALUES (?, 1, 'blocking', 'no index', 'sent')`,
  ).run(check);
  const planned = run(4, 'running');
  agent('pay', 4, planned, { status: 'closed' });
  db.prepare(
    `INSERT INTO job_steps (job, id, position, definition, updated_at) VALUES (4, 'a', 0, '{}', ?)`,
  ).run(AT);
  const proposed = run(5, 'running');
  agent('mail', 5, proposed, { status: 'closed' });
  db.prepare(
    `INSERT INTO launch_proposals (session, status, request, fields, created_at, updated_at)
     VALUES ('s1', 'ready', '{}', '{"name":"mail-2","task":"t","job":5}', ?, ?)`,
  ).run(AT, AT);
  run(6, 'running');
  const finished = run(7, 'done', 's1', 2);
  agent('old', 7, finished, { status: 'closed' });
  const left = run(8, 'left', 's2');
  agent('gone', 8, left, { session: 's2', target: 'x', blockedOn: 'x' });
  const jobless = run(null, 'running', 's2');
  agent('solo', null, jobless, { session: 's2' });
  for (const [id, name] of [
    [9, 'ship'],
    [10, 'docs'],
    [11, 'tax'],
    [12, 'cron'],
    [13, 'auth'],
  ] as const) {
    job(id);
    agent(name, id, run(id, 'running'), { status: 'closed' });
  }
  db.prepare("UPDATE jobs SET title = 'Été  Sale' WHERE id = 11").run();
  run(null, 'running', 's2');
  const propose = (fields: string | null, request = '{}') =>
    db
      .prepare(
        `INSERT INTO launch_proposals (session, status, request, fields, created_at, updated_at)
         VALUES ('s1', 'ready', ?, ?, ?, ?)`,
      )
      .run(request, fields, AT, AT);
  propose('not json', '{');
  propose('{"name":"a","task":"t","target":"ship"}');
  propose('{"name":"b","task":"t","attachments":[{"type":"for_main","agent":"docs"}]}');
  propose('{"name":"c","task":"t","job":"été sale"}');
  propose(null, '{"instruction":"Go","target":"cron"}');
  propose('{"name":"d","task":"t","job":"Sign IN"}');
  db.prepare(
    `INSERT INTO main_context (session, kind, data, created_at)
     VALUES ('s1', 'job.renamed', '{"job":13,"from":"sign in","title":"Job 13"}', ?)`,
  ).run(AT);
  return db;
}

test('v58 drops workflow runs, tells what they had left and closes only what they held', () => {
  const db = populated();
  const before = everyRow(db);
  const kept = schema(db);

  migrate(db, 58);

  expect(schemaVersion(db)).toBe(58);
  expectSound(db);
  const after = everyRow(db);
  expect(Object.keys(after)).toEqual(Object.keys(before).filter((t) => t !== 'workflow_runs'));
  const closed = [2, 6];
  for (const table of Object.keys(after)) {
    const rows = after[table]!;
    if (table === 'agents') {
      expect(rows).toEqual(
        before[table]!.map(({ workflow_run: _run, step_index: _step, ...row }) =>
          row['name'] === 'search-check' ? { ...row, blocked_on: null } : row,
        ),
      );
    } else if (table === 'jobs') {
      expect(rows).toEqual(
        before[table]!.map((row) =>
          closed.includes(row['id'] as number)
            ? { ...row, state: 'closed', updated_at: expect.any(String) }
            : row,
        ),
      );
    } else if (table === 'main_context' || table === 'changes') {
      expect(rows.slice(0, before[table]!.length)).toEqual(before[table]);
    } else {
      expect(rows, table).toEqual(before[table]);
    }
  }
  const added = after['changes']!.slice(before['changes']!.length);
  expect(added.map(({ entity, op }) => `${String(entity)} ${String(op)}`)).toEqual([
    'agent update',
    'job update',
    'job update',
  ]);

  const told = after['main_context']!.slice(before['main_context']!.length).map((row) => ({
    session: row['session'],
    kind: row['kind'],
    ...(JSON.parse(row['data'] as string) as { runs: object[] }),
  }));
  const next = ['review', 'implement'];
  const line = (id: number, agents: string[], rest = next, recheck: string[][] = []) => ({
    id,
    name: 'feature',
    agents,
    next: rest,
    recheck,
  });
  expect(told).toEqual([
    {
      session: 's1',
      kind: 'workflows.removed',
      runs: [
        line(1, ['cart']),
        line(2, [], ['implement']),
        line(3, ['search', 'search-check'], ['implement'], [['search-check', 'search']]),
        line(4, []),
        line(5, []),
        line(6, []),
        ...[10, 11, 12, 13, 14].map((id) => line(id, [])),
      ],
    },
    { session: 's2', kind: 'workflows.removed', runs: [line(9, ['solo']), line(15, [])] },
  ]);

  expect(schema(db).filter(({ sql }) => /workflow|step_index/.test(sql as string))).toEqual([]);
  const others = (entries: Row[]) =>
    entries.filter(
      ({ type, name }) =>
        type !== 'table' && !/^(workflow_runs|agents_job_state|job_steps_job)/.test(name as string),
    );
  expect(others(schema(db))).toEqual(others(kept));

  db.prepare("UPDATE agents SET status = 'closed' WHERE name = 'cart'").run();
  expect(db.prepare('SELECT state FROM jobs WHERE id = 1').get()).toEqual({ state: 'closed' });
  db.prepare("UPDATE agents SET status = 'running' WHERE name = 'cart'").run();
  expect(db.prepare('SELECT state FROM jobs WHERE id = 1').get()).toEqual({ state: 'open' });
  db.prepare("UPDATE job_steps SET status = 'done' WHERE job = 4").run();
  expect(db.prepare('SELECT state FROM jobs WHERE id = 4').get()).toEqual({ state: 'closed' });
});

test('damaged JSON stops nothing', () => {
  const db = databaseAt(57);
  addSession(db, 's1');
  db.prepare(
    `INSERT INTO jobs (id, session, title, created_at, updated_at) VALUES (1, 's1', 'Cache', ?, ?)`,
  ).run(AT, AT);
  for (const snapshot of [
    'not json',
    '{"steps":"review"}',
    '{"steps":["review",null,{"kind":{}},{"kind":"test"}]}',
  ]) {
    addRun(db, 's1');
    db.prepare(
      'UPDATE workflow_runs SET job = 1, step_index = -1, snapshot = ? WHERE snapshot = ?',
    ).run(snapshot, '{}');
  }
  for (const text of [
    'not json',
    '[1]',
    '"text"',
    '{"attachments":"ship","job":{}}',
    '{"attachments":[1,"ship",null,[2]],"target":[]}',
  ]) {
    db.prepare(
      `INSERT INTO launch_proposals (session, status, request, fields, created_at, updated_at)
       VALUES ('s1', 'ready', ?, ?, ?, ?)`,
    ).run(text, text, AT, AT);
    db.prepare(
      `INSERT INTO main_context (session, kind, data, created_at) VALUES ('s1', 'job.renamed', ?, ?)`,
    ).run(text, AT);
  }

  migrate(db, 58);

  expectSound(db);
  expect(db.prepare('SELECT state FROM jobs').get()).toEqual({ state: 'closed' });
  const { data } = db
    .prepare("SELECT data FROM main_context WHERE kind = 'workflows.removed'")
    .get() as { data: string };
  const { runs } = JSON.parse(data) as { runs: { next: string[] }[] };
  expect(runs.map(({ next }) => next)).toEqual([[], [], ['test']]);
});

test('a run already told of, its agents gone from it, is not told again', () => {
  const db = databaseAt(57);
  addSession(db, 's1');
  db.prepare(
    `INSERT INTO jobs (id, session, title, created_at, updated_at) VALUES (1, 's1', 'Cache', ?, ?)`,
  ).run(AT, AT);
  const run = addRun(db, 's1');
  db.prepare('UPDATE workflow_runs SET job = 1').run();
  db.prepare(
    `INSERT INTO main_context (session, kind, data, created_at) VALUES ('s1', 'workflows.removed', ?, ?)`,
  ).run(JSON.stringify({ text: `- feature (run ${run}): no agent is left open` }), AT);

  migrate(db, 58);

  expect(db.prepare('SELECT COUNT(*) AS n FROM main_context').get()).toEqual({ n: 1 });
});

test('v58 changes no row of a database that never had a run', () => {
  const db = databaseAt(57);
  addSession(db, 's1');
  db.prepare(
    `INSERT INTO jobs (id, session, title, created_at, updated_at) VALUES (1, 's1', 'Cache', ?, ?)`,
  ).run(AT, AT);
  const id = addAgent(db, 's1', 'cart');
  db.prepare('UPDATE agents SET job = 1 WHERE id = ?').run(id);
  const before = everyRow(db);

  migrate(db, 58);

  expectSound(db);
  const { workflow_runs: _runs, ...expected } = before;
  expected['agents'] = before['agents']!.map(
    ({ workflow_run: _run, step_index: _step, ...row }) => row,
  );
  expect(everyRow(db)).toEqual(expected);
});

test('v58 stopped in the middle leaves v57 whole', () => {
  const db = populated();
  db.exec(`CREATE TRIGGER stop BEFORE UPDATE OF state ON jobs WHEN NEW.state = 'closed'
    BEGIN SELECT RAISE(ABORT, 'stopped here'); END`);
  const before = everyRow(db);
  const kept = schema(db);

  expect(() => migrate(db, 58)).toThrow('stopped here');

  expect(schemaVersion(db)).toBe(57);
  expect(everyRow(db)).toEqual(before);
  expect(schema(db)).toEqual(kept);
  expectSound(db);
  db.exec('DROP TRIGGER stop');
  migrate(db, 58);
  expectSound(db);
});
