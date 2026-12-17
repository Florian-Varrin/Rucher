import { type WorkflowDefinition, WorkflowDefinitionSchema } from '@rucher/protocol';
import { type Ctx, nowIso } from './context.ts';
import { CarnetError } from './errors.ts';
import { stepTransition } from './workflow-registry.ts';

// running: its current agent works or waits for its gesture; looping: a loop step sent work back
// and waits for the source to finish; done: its last step closed; left: it stopped before.
export const RUN_STATUSES = ['running', 'looping', 'done', 'left'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export interface WorkflowRun {
  id: number;
  session: string;
  name: string;
  workflow: WorkflowDefinition;
  stepIndex: number;
  agentId: number | null;
  // Rounds of the current step's loop already sent back.
  reviewRounds: number;
  status: RunStatus;
  startedAt: string;
  updatedAt: string;
}

interface RunRow {
  id: number;
  session: string;
  name: string;
  snapshot: string;
  step_index: number;
  agent_id: number | null;
  review_rounds: number;
  status: RunStatus;
  started_at: string;
  updated_at: string;
}

function toRun(row: RunRow): WorkflowRun {
  return {
    id: Number(row.id),
    session: row.session,
    name: row.name,
    workflow: WorkflowDefinitionSchema.parse(JSON.parse(row.snapshot)),
    stepIndex: Number(row.step_index),
    agentId: row.agent_id === null ? null : Number(row.agent_id),
    reviewRounds: Number(row.review_rounds),
    status: row.status,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
  };
}

export function isOpenRun(run: Pick<WorkflowRun, 'status'>): boolean {
  return run.status === 'running' || run.status === 'looping';
}

export function createRun(
  ctx: Ctx,
  session: string,
  workflow: WorkflowDefinition,
  stepIndex: number,
): WorkflowRun {
  const at = nowIso(ctx);
  const result = ctx.db
    .prepare(
      `INSERT INTO workflow_runs (session, name, snapshot, step_index, status, started_at, updated_at)
       VALUES (?, ?, ?, ?, 'running', ?, ?)`,
    )
    .run(session, workflow.name, JSON.stringify(workflow), stepIndex, at, at);
  return requireRun(ctx, Number(result.lastInsertRowid));
}

export function getRun(ctx: Ctx, id: number): WorkflowRun | undefined {
  const row = ctx.db.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(id) as
    | RunRow
    | undefined;
  return row && toRun(row);
}

export function requireRun(ctx: Ctx, id: number): WorkflowRun {
  const run = getRun(ctx, id);
  if (!run) throw new CarnetError('INVALID_WORKFLOW', `No workflow run ${id}`);
  return run;
}

export function listRuns(ctx: Ctx, session: string): WorkflowRun[] {
  const rows = ctx.db
    .prepare('SELECT * FROM workflow_runs WHERE session = ? ORDER BY id')
    .all(session) as unknown as RunRow[];
  return rows.map(toRun);
}

/** The run moves to a step held by an agent; a new step starts with no round sent. */
export function moveRun(ctx: Ctx, id: number, stepIndex: number, agentId: number): WorkflowRun {
  ctx.db
    .prepare(
      `UPDATE workflow_runs SET step_index = ?, agent_id = ?, review_rounds = 0,
         status = 'running', updated_at = ? WHERE id = ?`,
    )
    .run(stepIndex, agentId, nowIso(ctx), id);
  return requireRun(ctx, id);
}

export function setRunStatus(
  ctx: Ctx,
  id: number,
  status: RunStatus,
  reviewRounds?: number,
): WorkflowRun {
  ctx.db
    .prepare(
      `UPDATE workflow_runs SET status = ?, review_rounds = COALESCE(?, review_rounds),
         updated_at = ? WHERE id = ?`,
    )
    .run(status, reviewRounds ?? null, nowIso(ctx), id);
  return requireRun(ctx, id);
}

/**
 * A run whose current agent closes is done on its last step. Before it, a spawn can still start
 * the next step from the closed agent's deliverable; a promotion cannot, so the run is left.
 */
export function endRunsOf(ctx: Ctx, agentId: number): void {
  const rows = ctx.db
    .prepare("SELECT * FROM workflow_runs WHERE agent_id = ? AND status IN ('running', 'looping')")
    .all(agentId) as unknown as RunRow[];
  for (const run of rows.map(toRun)) {
    const last = run.stepIndex >= run.workflow.steps.length - 1;
    const transition = stepTransition(run.workflow.steps, run.stepIndex);
    if (!last && transition?.startsWith('spawn ')) {
      if (run.status === 'looping') setRunStatus(ctx, run.id, 'running');
      continue;
    }
    setRunStatus(ctx, run.id, last ? 'done' : 'left');
  }
}
