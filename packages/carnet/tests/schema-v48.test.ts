import type { DatabaseSync } from 'node:sqlite';
import { kindDefOf } from '@rucher/protocol';
import { expect, test } from 'vite-plus/test';
import {
  agentAccess,
  deliverOf,
  getAgentById,
  getRun,
  loopHolds,
  migrate,
  openLaunchProposals,
  pendingMainContext,
  schemaVersion,
  toAgent,
  updateAgent,
  V20_KIND_DEFS,
} from '../src/index.ts';
import { addSession, AT, databaseAt, testContext } from './jobs-helpers.ts';

const IMPLEMENT = {
  ...(V20_KIND_DEFS.implement as object),
  deliver: { level: 'worktree', target: 'main' },
};
const FREE = {
  ...(V20_KIND_DEFS.implement as object),
  name: 'free',
  access: ['read-only', 'worktree'],
  produces: { declared: ['report', 'worktree'] },
  contract: 'What you hand in: `report`, `plan`, `findings`, `worktree`, a list. git worktree',
};
const REVIEW = {
  ...(V20_KIND_DEFS.review as object),
  access: ['read-only'],
  produces: ['findings'],
};
const LOOP = {
  name: 'feature',
  layer: 'inline',
  steps: [{ kind: 'implement' }, { kind: 'review', via: 'spawn', loop: { back: 'resume source' } }],
  notes: 'one worktree per loop',
};

interface Seed {
  name: string;
  kind: string;
  kindDef: object;
  status?: string;
  target?: string;
  base?: string;
  worktree?: string;
  produced?: string[];
  run?: number;
  step?: number;
}

function seed(db: DatabaseSync, agent: Seed): number {
  const result = db
    .prepare(
      `INSERT INTO agents (session, name, kind, kind_def, status, task, target, base_commit,
         worktree, produced, workflow_run, step_index, started_at, updated_at)
       VALUES ('s1', ?, ?, ?, ?, 't', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      agent.name,
      agent.kind,
      JSON.stringify(agent.kindDef),
      agent.status ?? 'running',
      agent.target ?? null,
      agent.base ?? null,
      agent.worktree ?? null,
      agent.produced ? JSON.stringify(agent.produced) : null,
      agent.run ?? null,
      agent.step ?? null,
      AT,
      AT,
    );
  return Number(result.lastInsertRowid);
}

function proposal(db: DatabaseSync, fields: object | null, status = 'ready'): number {
  const result = db
    .prepare(
      `INSERT INTO launch_proposals (session, status, request, fields, created_at, updated_at)
       VALUES ('s1', ?, '{"instruction":"Cache the cart"}', ?, ?, ?)`,
    )
    .run(status, fields && JSON.stringify(fields), AT, AT);
  return Number(result.lastInsertRowid);
}

const count = (db: DatabaseSync, table: string) =>
  (db.prepare(`SELECT count(*) AS total FROM ${table}`).get() as { total: number }).total;

function populated() {
  const db = databaseAt(47);
  addSession(db, 's1');
  const run = Number(
    db
      .prepare(
        `INSERT INTO workflow_runs (session, name, snapshot, step_index, status, started_at, updated_at)
         VALUES ('s1', 'feature', ?, 1, 'looping', ?, ?)`,
      )
      .run(JSON.stringify(LOOP), AT, AT).lastInsertRowid,
  );
  const cart = seed(db, {
    name: 'cart',
    kind: 'implement',
    kindDef: IMPLEMENT,
    base: 'abc123',
    worktree: '/run/shop/worktrees/cart',
    produced: ['questions', 'worktree'],
    run,
    step: 0,
  });
  const check = seed(db, {
    name: 'cart-check',
    kind: 'review',
    kindDef: REVIEW,
    target: 'cart',
    status: 'apply',
    run,
    step: 1,
  });
  db.prepare('UPDATE workflow_runs SET agent_id = ? WHERE id = ?').run(check, run);
  const free = seed(db, { name: 'tidy', kind: 'free', kindDef: FREE, base: 'b1' });
  const closed = seed(db, {
    name: 'old',
    kind: 'implement',
    kindDef: V20_KIND_DEFS.implement!,
    status: 'closed',
  });
  return { db, run, cart, check, free, closed };
}

test('v48 keeps every row and moves the worktree and base commit to the isolated space', () => {
  const { db, cart, free, closed } = populated();
  const tables = ['agents', 'workflow_runs', 'jobs', 'events', 'sessions'];
  const before = tables.map((table) => count(db, table));

  migrate(db, 48);

  expect(schemaVersion(db)).toBe(48);
  expect(tables.map((table) => count(db, table))).toEqual(before);
  const rows = db
    .prepare('SELECT id, isolated_space, provider_data, produced FROM agents ORDER BY id')
    .all() as { id: number; isolated_space: string | null; provider_data: string | null }[];
  expect(rows.find((row) => row.id === cart)).toEqual({
    id: cart,
    isolated_space: '/run/shop/worktrees/cart',
    provider_data: '{"baseCommit":"abc123"}',
    produced: '["questions","changes"]',
  });
  expect(rows.find((row) => row.id === free)).toMatchObject({
    isolated_space: null,
    provider_data: '{"baseCommit":"b1"}',
  });
  expect(rows.find((row) => row.id === closed)).toMatchObject({ provider_data: null });
});

test('v48 rewrites the kept kind definitions, which stay readable', () => {
  const { db, cart, free, closed } = populated();

  migrate(db, 48);

  const ctx = testContext(db);
  const agent = (id: number) => getAgentById(ctx, id)!;
  expect(kindDefOf(agent(cart))).toMatchObject({
    access: ['isolated'],
    produces: ['changes'],
    deliver: { level: 'isolated', target: 'main' },
  });
  expect(agentAccess(agent(cart))).toBe('isolated');
  expect(deliverOf(agent(cart))).toEqual({ level: 'isolated', target: 'main' });
  expect(kindDefOf(agent(free))).toMatchObject({
    access: ['read-only', 'isolated'],
    produces: { declared: ['report', 'changes'] },
    contract: 'What you hand in: `report`, `plan`, `findings`, `changes`, a list. git worktree',
  });
  expect(kindDefOf(agent(closed))).toMatchObject({ access: ['isolated'] });
});

test('v48 leaves a running loop usable', () => {
  const { db, run, cart, check } = populated();

  migrate(db, 48);

  const ctx = testContext(db);
  expect(getRun(ctx, run)).toMatchObject({ status: 'looping', workflow: LOOP });
  const agents = db
    .prepare('SELECT * FROM agents')
    .all()
    .map((row) => toAgent(row as never));
  expect(loopHolds(agents, [getRun(ctx, run)!]).get('cart')?.id).toBe(check);
  updateAgent(ctx, 's1', 'cart', { status: 'apply' });
  expect(getAgentById(ctx, cart)).toMatchObject({
    status: 'apply',
    providerData: { baseCommit: 'abc123' },
  });
});

test('v48 rewrites the deliver level of launch proposals and the lines not yet delivered', () => {
  const db = databaseAt(47);
  addSession(db, 's1');
  const fields = { name: 'cart', task: 't', kind: 'implement' };
  proposal(db, { ...fields, deliver: 'worktree' });
  proposal(db, { ...fields, deliver: { level: 'worktree', target: 'own' } });
  proposal(db, { ...fields, deliver: 'commit' });
  proposal(db, null, 'requested');
  db.prepare(
    `INSERT INTO main_context (session, kind, data, created_at)
     VALUES ('s1', 'agent.ended', ?, ?)`,
  ).run(JSON.stringify({ name: 'cart', status: 'apply', produced: ['worktree'] }), AT);

  migrate(db, 48);

  const ctx = testContext(db);
  expect(openLaunchProposals(ctx, 's1').map((open) => open.fields?.deliver)).toEqual([
    'isolated',
    { level: 'isolated', target: 'own' },
    'commit',
    undefined,
  ]);
  expect(pendingMainContext(ctx, 's1')[0]!.data).toMatchObject({ produced: ['changes'] });
});
