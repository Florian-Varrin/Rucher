import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import {
  activeDays,
  agedSessions,
  listSessions,
  logEvent,
  type Ctx,
  createSession,
  demoteSession,
  dropSession,
  endSession,
  markActive,
  MEMORY_DB,
  migrate,
  promoteSession,
  readEvents,
  keepJobSeen,
  logJobMove,
  releaseSession,
  V20_KIND_DEFS,
  sessionState,
  sessionStates,
  setTable,
  startTurn,
  waitTurn,
} from '../src/index.ts';

function setup(): { ctx: Ctx; at: (iso: string) => void } {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  let now = new Date('2026-01-01T12:00:00.000Z');
  const ctx = {
    db,
    now: () => now,
    workspace: 'shop',
    documents: {} as Ctx['documents'],
  } satisfies Ctx;
  return { ctx, at: (iso) => void (now = new Date(iso)) };
}

function newSession(ctx: Ctx, id: string, kind: 'active' | 'temp' = 'active') {
  const session = createSession(ctx, { id, kind, name: kind === 'active' ? id : null, cwd: '/x' });
  return endSession(ctx, session.id);
}

function activeOn(ctx: Ctx, at: (iso: string) => void, session: string, day: number) {
  at(`2026-01-${String(day).padStart(2, '0')}T12:00:00.000Z`);
  markActive(ctx, session);
}

test('v34 backfills archived rows to archived_at and drops summary', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 33);
  db.exec(
    `INSERT INTO sessions (id, workspace, status, created_at, last_active_at)
     VALUES ('old', 'shop', 'archived', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`,
  );
  migrate(db);
  const row = db.prepare("SELECT status, archived_at FROM sessions WHERE id = 'old'").get() as {
    status: string;
    archived_at: string;
  };
  expect(row).toEqual({ status: 'idle', archived_at: '2026-01-02T00:00:00.000Z' });
  const columns = (db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]).map(
    (column) => column.name,
  );
  expect(columns).not.toContain('summary');
});

test('session.active is written once per local day and left out of the journal', () => {
  const { ctx, at } = setup();
  newSession(ctx, 'a');
  at('2026-01-02T08:00:00.000Z');
  markActive(ctx, 'a');
  markActive(ctx, 'a');
  const count = ctx.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'session.active'");
  expect((count.get() as { n: number }).n).toBe(1);
  expect(readEvents(ctx, { session: 'a' }).map((event) => event.type)).not.toContain(
    'session.active',
  );
});

test('an archive by hand is no active day of the workspace', () => {
  const { ctx } = setup();
  newSession(ctx, 'a');
  logEvent(ctx, 'a', { type: 'session.archived' });
  expect(activeDays(ctx)).toEqual([]);
});

test('a live session is running, or waiting when its turn waits', () => {
  const { ctx } = setup();
  const session = createSession(ctx, { id: 'a', kind: 'active', name: 'a', cwd: '/x' });
  startTurn(ctx, 'a');
  expect(sessionState(ctx, session).activity).toBe('running');
  waitTurn(ctx, 'a');
  expect(sessionState(ctx, session).activity).toBe('waiting');
  expect(sessionState(ctx, session, undefined, { permissionPending: true }).activity).toBe(
    'waiting',
  );
});

test('a dead process with stale running state is idle', () => {
  const { ctx } = setup();
  const session = createSession(ctx, { id: 'a', kind: 'active', name: 'a', cwd: '/x' });
  startTurn(ctx, 'a');
  const ended = endSession(ctx, session.id);
  expect(sessionState(ctx, ended).activity).toBe('idle');
});

test('age counts active days of the workspace after the idle day, per kind thresholds', () => {
  const { ctx, at } = setup();
  const named = newSession(ctx, 'n');
  const temp = newSession(ctx, 't', 'temp');
  const other = newSession(ctx, 'o');
  const states = () => sessionStates(ctx, [named, temp, other]);
  expect(states().get('n')?.age).toBe('recent');
  activeOn(ctx, at, 'o', 2);
  expect(states().get('t')?.age).toBe('recent');
  activeOn(ctx, at, 'o', 3);
  expect(states().get('t')?.age).toBe('past');
  expect(states().get('n')?.age).toBe('recent');
  activeOn(ctx, at, 'o', 4);
  expect(states().get('t')?.age).toBe('past');
  expect(states().get('n')?.age).toBe('past');
  activeOn(ctx, at, 'o', 5);
  expect(states().get('t')?.age).toBe('dormant');
  expect(states().get('n')?.age).toBe('past');
  for (const day of [6, 7, 8, 9, 10, 11]) activeOn(ctx, at, 'o', day);
  expect(states().get('t')?.age).toBe('archived');
  expect(states().get('n')?.age).toBe('dormant');
});

test('a session the server releases keeps the age it had', () => {
  const { ctx, at } = setup();
  createSession(ctx, { id: 'a', kind: 'active', name: 'a', cwd: '/x' });
  newSession(ctx, 'b');
  for (const day of [2, 3, 4]) activeOn(ctx, at, 'b', day);
  at('2026-01-05T12:00:00.000Z');
  const released = releaseSession(ctx, 'a');
  expect(released.lastActiveAt).toBe('2026-01-01T12:00:00.000Z');
  expect(sessionState(ctx, released).age).toBe('past');
  expect(activeDays(ctx)).not.toContain('2026-01-05');
});

test('what the server records of a job by itself leaves the age and the active days', () => {
  const { ctx, at } = setup();
  const old = newSession(ctx, 'a');
  newSession(ctx, 'b');
  for (const day of [2, 3, 4]) activeOn(ctx, at, 'b', day);
  at('2026-01-05T12:00:00.000Z');
  keepJobSeen(ctx, 'a', { job: 1, ended: true, snapshot: '{}' });
  logJobMove(ctx, 'a', { job: 1, text: 'ended' });
  logEvent(ctx, 'a', { type: 'job_notified', payload: { job: 1 } });
  expect(sessionState(ctx, old).age).toBe('past');
  expect(activeDays(ctx)).not.toContain('2026-01-05');
});

test('promote and demote only change which thresholds apply', () => {
  const { ctx, at } = setup();
  const temp = newSession(ctx, 't', 'temp');
  newSession(ctx, 'o');
  for (const day of [2, 3, 4, 5]) activeOn(ctx, at, 'o', day);
  expect(sessionState(ctx, temp).age).toBe('dormant');
  const promoted = promoteSession(ctx, 't', 'kept');
  expect(sessionState(ctx, promoted).age).toBe('past');
  expect(sessionState(ctx, demoteSession(ctx, 't')).age).toBe('dormant');
});

test('archiving stamps archived_at and refuses a session that is not idle', () => {
  const { ctx } = setup();
  const live = createSession(ctx, { id: 'a', kind: 'active', name: 'a', cwd: '/x' });
  startTurn(ctx, live.id);
  expect(() => dropSession(ctx, live.id)).toThrow('not idle');
  const idle = newSession(ctx, 'b');
  const dropped = dropSession(ctx, idle.id);
  expect(dropped.archivedAt).not.toBeNull();
  expect(sessionState(ctx, dropped).age).toBe('archived');
});

test('an ended session with an agent in review is waiting and stays recent', () => {
  const { ctx, at } = setup();
  const session = newSession(ctx, 'a');
  ctx.db
    .prepare(
      `INSERT INTO agents (session, name, status, started_at, updated_at, kind, kind_def)
       VALUES ('a', 'cache', 'review', '2026-01-01', '2026-01-01', 'plan', ?)`,
    )
    .run(JSON.stringify(V20_KIND_DEFS.plan));
  newSession(ctx, 'o');
  for (const day of [2, 3, 4, 5]) activeOn(ctx, at, 'o', day);
  expect(sessionState(ctx, session)).toEqual({ activity: 'waiting', age: 'recent' });
});

test("another workspace's activity does not age a session", () => {
  const { ctx, at } = setup();
  const session = newSession(ctx, 'a');
  ctx.db.exec(
    "INSERT INTO sessions (id, workspace, created_at, last_active_at) VALUES ('x', 'blog', '2026-01-01', '2026-01-01')",
  );
  for (const day of [2, 3, 4, 5]) activeOn(ctx, at, 'x', day);
  expect(sessionState(ctx, session).age).toBe('recent');
});

function insertAgent(
  ctx: Ctx,
  fields: { name: string; status: string; kind: string; target?: string },
) {
  ctx.db
    .prepare(
      `INSERT INTO agents (session, name, status, started_at, updated_at, kind, kind_def, target)
       VALUES ('a', ?, ?, '2026-01-01', '2026-01-01', ?, ?, ?)`,
    )
    .run(
      fields.name,
      fields.status,
      fields.kind,
      JSON.stringify(
        fields.kind === 'implement'
          ? { ...(V20_KIND_DEFS.implement as object), access: ['isolated'], produces: ['changes'] }
          : V20_KIND_DEFS[fields.kind],
      ),
      fields.target ?? null,
    );
}

test('an apply agent blocked by an open review does not make an ended session wait', () => {
  const { ctx } = setup();
  const session = newSession(ctx, 'a');
  insertAgent(ctx, { name: 'impl', status: 'apply', kind: 'implement' });
  insertAgent(ctx, { name: 'check', status: 'running', kind: 'review', target: 'impl' });
  expect(sessionState(ctx, session).activity).toBe('idle');
});

test('an agent named on the Main line does not make an ended session wait', () => {
  const { ctx } = setup();
  const session = newSession(ctx, 'a');
  insertAgent(ctx, { name: 'cache', status: 'review', kind: 'plan' });
  setTable(ctx, 'a', { text: 'cache: reading the report' });
  expect(sessionState(ctx, session).activity).toBe('idle');
});

test('a Main line older than the status of the agent it names lets an ended session wait', () => {
  const { ctx } = setup();
  const session = newSession(ctx, 'a');
  setTable(ctx, 'a', { text: 'cache: revising the plan' });
  insertAgent(ctx, { name: 'cache', status: 'review', kind: 'plan' });
  ctx.db.prepare('UPDATE agents SET status_since = ?').run('2026-01-01T12:00:01.000Z');
  expect(sessionState(ctx, session).activity).toBe('waiting');
});

test('the age sweep skips a session whose process is still live', () => {
  const { ctx, at } = setup();
  const ended = newSession(ctx, 't', 'temp');
  createSession(ctx, { id: 'live', kind: 'temp', name: null, cwd: '/x' });
  newSession(ctx, 'o');
  for (const day of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) activeOn(ctx, at, 'o', day);
  const aged = agedSessions(ctx, listSessions(ctx, { includeTemp: true })).map((s) => s.id);
  expect(aged).toContain(ended.id);
  expect(aged).not.toContain('live');
});
