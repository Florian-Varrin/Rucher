import { expect, test } from 'vite-plus/test';
import {
  addQuestions,
  archiveSessionRow,
  archiveWorkspaceSessions,
  dropAgent,
  mergeSessions,
  replaceFindings,
  getAgent,
  handJobToOrchestrator,
  listJobs,
  listPassedUp,
  logEvent,
  migrate,
  openJob,
  passUp,
  readEvents,
  schemaVersion,
  startOrchestrator,
} from '../src/index.ts';
import { addAgent, addSession, AT, databaseAt, testContext } from './jobs-helpers.ts';

function populated() {
  const db = databaseAt(55);
  addSession(db, 's1');
  db.prepare(
    `INSERT INTO jobs (id, session, title, created_at, updated_at) VALUES (1, 's1', 'Cache', ?, ?)`,
  ).run(AT, AT);
  const open = addAgent(db, 's1', 'cart');
  addAgent(db, 's1', 'done', { status: 'closed' });
  db.prepare("UPDATE agents SET job = 1, level = 3 WHERE name = 'cart'").run();
  db.prepare(
    `INSERT INTO events (session, at, type, agent, agent_id, note) VALUES ('s1', ?, 'started', 'cart', ?, 'go')`,
  ).run(AT, open);
  return db;
}

const rows = (db: ReturnType<typeof databaseAt>, table: string) =>
  db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
const schema = (db: ReturnType<typeof databaseAt>) =>
  db
    .prepare(
      `SELECT name, sql FROM sqlite_master
       WHERE (type = 'trigger' OR (type = 'index' AND tbl_name = 'agents')) AND sql IS NOT NULL
       ORDER BY name`,
    )
    .all();

test('v56 adds the role, the handover, the authorisation and the items passed up, and changes nothing else', () => {
  const db = populated();
  const tables = ['sessions', 'agents', 'jobs', 'events', 'changes', 'search_docs'];
  const before = Object.fromEntries(tables.map((table) => [table, rows(db, table)]));
  const kept = schema(db);

  migrate(db, 56);

  expect(schemaVersion(db)).toBe(56);
  const added: Record<string, object> = {
    agents: { role: 'agent' },
    jobs: { handover: null },
    events: { authorised_by: null, authorised_words: null },
  };
  for (const table of tables) {
    expect(rows(db, table), table).toEqual(
      before[table]!.map((row) => ({ ...row, ...added[table] })),
    );
  }
  expect(rows(db, 'passed_up')).toEqual([]);
  const after = schema(db);
  const isNew = (name: string) =>
    /^(agents_job_orchestrator$|passed_up_|jobs_lead_closed$)/.test(name);
  expect(after.filter((entry) => !isNew(entry['name'] as string))).toEqual(kept);
  expect(after.map((entry) => entry['name']).filter((name) => isNew(name as string))).toEqual([
    'agents_job_orchestrator',
    'jobs_lead_closed',
    'passed_up_agent_moved',
    'passed_up_changes_delete',
    'passed_up_changes_insert',
    'passed_up_changes_update',
    'passed_up_finding_gone',
    'passed_up_question_gone',
  ]);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

test('only an orchestrator goes without a kind, and a job has one at most', () => {
  const db = populated();
  migrate(db);
  const insert = (role: string, kind: string | null, job: number | null = 1) =>
    db
      .prepare(
        `INSERT INTO agents (session, name, role, kind, kind_def, status, job, started_at, updated_at)
         VALUES ('s1', ?, ?, ?, ?, 'running', ?, ?, ?)`,
      )
      .run(`${role}-${kind}-${Math.random()}`, role, kind, kind && '{}', job, AT, AT);
  expect(() => insert('agent', null)).toThrow('CHECK');
  expect(() => insert('orchestrator', 'implement')).toThrow('CHECK');
  insert('orchestrator', null);
  expect(() => insert('orchestrator', null)).toThrow('UNIQUE');
  expect(() => db.prepare("UPDATE agents SET produced = '[]' WHERE kind IS NULL").run()).toThrow(
    'CHECK',
  );
});

test('a job passes from the session to its orchestrator and stays the same job', () => {
  const db = populated();
  migrate(db);
  const ctx = testContext(db);
  const { id } = openJob(ctx, 's1', 'Chain');
  const handover = { words: ' Go on ', source: 'message' as const, ref: 'm-1' };
  expect(() => handJobToOrchestrator(ctx, 's1', id, handover)).toThrow('no open orchestrator');

  const lead = startOrchestrator(ctx, 's1', { name: 'conductor', job: id });
  expect(lead).toMatchObject({ role: 'orchestrator', kind: null, isolatedSpace: null, level: 1 });
  expect(() => startOrchestrator(ctx, 's1', { name: 'second', job: id })).toThrow('conductor');
  expect(getAgent(ctx, 's1', 'cart')!.role).toBe('agent');

  expect(handJobToOrchestrator(ctx, 's1', id, handover)).toMatchObject({
    id,
    title: 'Chain',
    owner: 'orchestrator',
    handover,
  });
  expect(listJobs(ctx, 's1')[0]).toMatchObject({ owner: 'session', handover: null });
});

test('a gesture keeps what authorised it, with the words only an orchestrator or a session claims', () => {
  const db = populated();
  migrate(db);
  const ctx = testContext(db);
  const authorisation = { by: 'orchestrator' as const, words: '  apply it\nthen commit ' };
  expect(logEvent(ctx, 's1', { type: 'applied', authorisation }).authorisation).toEqual(
    authorisation,
  );
  expect(
    logEvent(ctx, 's1', { type: 'committed', authorisation: { by: 'main' } }).authorisation,
  ).toEqual({ by: 'main' });
  expect(() =>
    logEvent(ctx, 's1', { type: 'applied', authorisation: { by: 'human', words: 'x' } }),
  ).toThrow('orchestrator');
  expect(readEvents(ctx, { session: 's1' })[0]!.authorisation).toBeNull();
});

test('an item passed up says by whom and why, the latest mark replacing the former', () => {
  const db = populated();
  migrate(db);
  const ctx = testContext(db);
  passUp(ctx, 's1', 'question:1:1', { by: 'decider', why: 'unsure' });
  passUp(ctx, 's1', 'question:1:1', { by: 'orchestrator', why: 'not in the discussion' });
  expect([...listPassedUp(ctx, 's1')]).toEqual([
    ['question:1:1', { by: 'orchestrator', why: 'not in the discussion', at: AT }],
  ]);
  expect(() => passUp(ctx, 's1', 'question:1:1', { by: 'main', why: '' })).toThrow('why');
  expect(
    db.prepare("SELECT COUNT(*) AS count FROM changes WHERE entity = 'passed_up'").get(),
  ).toEqual({ count: 2 });
});

function ledJob() {
  const db = populated();
  migrate(db);
  const ctx = testContext(db);
  const { id } = openJob(ctx, 's1', 'Chain');
  const handover = { words: 'Go on', source: 'message' as const };
  const lead = () => {
    startOrchestrator(ctx, 's1', { name: 'conductor', job: id });
    return handJobToOrchestrator(ctx, 's1', id, handover);
  };
  const job = () => listJobs(ctx, 's1').find((found) => found.id === id)!;
  lead();
  return { db, ctx, id, lead, job, handover };
}

const closings: [string, (led: ReturnType<typeof ledJob>) => void][] = [
  ['a drop', ({ ctx }) => dropAgent(ctx, 's1', 'conductor')],
  ['the archive of its session', ({ ctx }) => archiveSessionRow(ctx, 's1')],
  ['the removal of its workspace', ({ db }) => archiveWorkspaceSessions(db, 'shop', AT)],
  [
    'a session merge that finds its name taken',
    ({ db, ctx }) => {
      addSession(db, 's2');
      addAgent(db, 's2', 'conductor');
      mergeSessions(ctx, 's1', 's2');
    },
  ],
];

test.each(closings)('%s gives the job back to the session and keeps the handover', (_, close) => {
  const led = ledJob();
  close(led);
  const row = led.db.prepare('SELECT owner, handover FROM jobs WHERE id = ?').get(led.id)!;
  expect(row['owner']).toBe('session');
  expect(JSON.parse(row['handover'] as string)).toEqual(led.handover);
});

test('a job given back takes a new orchestrator', () => {
  const { ctx, lead, job } = ledJob();
  dropAgent(ctx, 's1', 'conductor');
  expect(job()).toMatchObject({ owner: 'session', state: 'closed' });
  expect(lead()).toMatchObject({ owner: 'orchestrator', state: 'open' });
});

test('a mark goes once its agent hands in again, runs, moves on or closes', () => {
  const db = populated();
  migrate(db);
  const ctx = testContext(db);
  const id = getAgent(ctx, 's1', 'cart')!.id;
  const item = `agent:${id}`;
  const set = (change: string) => db.prepare(`UPDATE agents SET ${change} WHERE id = ?`).run(id);
  const kept = (change: string) => {
    passUp(ctx, 's1', item, { by: 'main', why: 'unsure' });
    set(change);
    return listPassedUp(ctx, 's1').has(item);
  };
  expect(kept("status = 'review'")).toBe(true);
  expect(kept("status = 'discussing'")).toBe(true);
  expect(kept("note = 'still'")).toBe(true);
  expect(kept("done_at = '2026-12-23T00:00:00.000Z'")).toBe(false);
  expect(kept("status = 'running'")).toBe(false);
  expect(kept("status = 'test'")).toBe(false);
  expect(kept("status = 'closed'")).toBe(false);
});

test('a mark on a replaced finding or question does not show on the next one', () => {
  const db = populated();
  migrate(db);
  const ctx = testContext(db);
  const id = getAgent(ctx, 's1', 'cart')!.id;
  const finding = { severity: 'to_fix' as const, text: 'Leak' };
  const question = { text: 'Which?', recommendation: 'A' };
  const items = [`finding:${id}:1`, `question:${id}:1`];
  const hand = () => {
    replaceFindings(ctx, 's1', 'cart', [finding], []);
    addQuestions(ctx, 's1', 'cart', [question]);
  };
  hand();
  for (const item of items) passUp(ctx, 's1', item, { by: 'main', why: 'unsure' });
  expect([...listPassedUp(ctx, 's1').keys()]).toEqual(items);
  hand();
  expect([...listPassedUp(ctx, 's1')]).toEqual([]);
});
