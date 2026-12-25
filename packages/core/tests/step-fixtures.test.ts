import { readFileSync } from 'node:fs';
import {
  addJobSteps,
  type Ctx,
  MEMORY_DB,
  openDatabase,
  openJob,
  statusView,
  updateJobStep,
} from '@rucher/carnet';
import { expect, test } from 'vite-plus/test';
import { planResult, readPlanSteps } from '../src/plan-steps.ts';

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../protocol/fixtures/${name}`, import.meta.url), 'utf8'))
    .response.result;
const planned = fixture('plan.show.json');
const during = fixture('state.snapshot.json').workspaces[0].sessions[0].jobs[0];
const AT = '2026-12-06T10:00:00.000Z';
const KIND = {
  name: 'implement',
  layer: 'built-in',
  abbr: 'im',
  mode: 'cold',
  access: ['isolated'],
  target: 'none',
  produces: ['changes'],
  contract: '',
};

test('the plan fixture is what its content reads as, none started', () => {
  expect(planResult(readPlanSteps(planned.content)!, [])).toEqual({ steps: planned.steps });
  expect(planned.steps.map((s: { wave: number }) => s.wave)).toEqual([1, 1, 2, 2, 3]);
});

test('the snapshot fixture is the same job while it runs', () => {
  const db = openDatabase(MEMORY_DB);
  const ctx: Ctx = {
    db,
    now: () => new Date(AT),
    workspace: 'shop',
    documents: {
      documentPath: (path) => path,
      pathKeys: (path) => [path],
      size: () => 0,
      heading: () => null,
    },
  };
  db.prepare(
    `INSERT INTO sessions (id, workspace, kind, status, interface, mode, created_at, last_active_at)
     VALUES ('s', 'shop', 'temp', 'idle', 'rucher', 'server', ?, ?)`,
  ).run(AT, AT);
  const { id: job } = openJob(ctx, 's', 'Cache');
  const agent = (name: string, status: string) =>
    Number(
      db
        .prepare(
          `INSERT INTO agents
             (session, name, task, status, kind, kind_def, job, started_at, updated_at)
           VALUES ('s', ?, ?, ?, 'implement', ?, ?, ?, ?)`,
        )
        .run(name, name, status, JSON.stringify(KIND), job, AT, AT).lastInsertRowid,
    );
  addJobSteps(
    ctx,
    's',
    job,
    planned.steps.map((entry: { step: unknown }) => entry.step),
  );
  const set = (id: string, status: 'applied' | 'handed-in' | 'running', agentId: number) =>
    updateJobStep(ctx, 's', job, id, { status, agentId });
  set('s1', 'applied', agent('redis', 'closed'));
  set('s2', 'applied', agent('headers', 'closed'));
  set('s3', 'handed-in', agent('invalidation', 'apply'));
  set('r3', 'running', agent('invalidation-review', 'running'));
  updateJobStep(ctx, 's', job, 'r3', { round: 1 });

  const [view] = statusView(ctx, { session: 's' }).sessions[0]!.jobs;
  expect(view!.steps).toEqual(during.steps);
  expect(view!.steps!.map((s) => [s.step.id, s.state, s.move, s.waitsOn])).toEqual([
    ['s1', 'applied', null, []],
    ['s2', 'applied', null, []],
    ['s3', 'held', null, ['r3']],
    ['r3', 'running', 'agent', []],
    ['r4', 'waiting', null, ['s3', 'r3']],
  ]);
});
