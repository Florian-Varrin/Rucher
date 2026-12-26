import type { Ctx } from './context.ts';

/** What the removal of workflows left unstarted in a session. */
export interface LeftRun {
  id: number;
  name: string;
  // Its agents still open, in the order they started.
  agents: string[];
  // The kinds of the steps it had not started.
  next: string[];
}

function stepsAfter(snapshot: string, index: number): string[] {
  try {
    const { steps } = JSON.parse(snapshot) as { steps?: { kind?: unknown }[] };
    return (steps ?? [])
      .slice(index + 1)
      .flatMap(({ kind }) => (typeof kind === 'string' ? [kind] : []));
  } catch {
    return [];
  }
}

const OPEN_WITH_AGENTS = `status IN ('running', 'looping')
  AND EXISTS (SELECT 1 FROM agents WHERE workflow_run = run.id)`;

export function sessionsWithLeftRuns(ctx: Ctx): string[] {
  const rows = ctx.db
    .prepare(`SELECT DISTINCT session FROM workflow_runs AS run WHERE ${OPEN_WITH_AGENTS}`)
    .all() as unknown as { session: string }[];
  return rows.map(({ session }) => session);
}

/**
 * The runs under way that still have agents, each given once: its agents leave it, and a reviewer
 * waiting for its loop's rework waits no more. The runs themselves are not written.
 */
export function takeLeftRuns(ctx: Ctx, session: string): LeftRun[] {
  const rows = ctx.db
    .prepare(
      `SELECT id, name, snapshot, step_index FROM workflow_runs AS run
       WHERE session = ? AND ${OPEN_WITH_AGENTS}
       ORDER BY id`,
    )
    .all(session) as unknown as {
    id: number;
    name: string;
    snapshot: string;
    step_index: number;
  }[];
  return rows.map((row) => {
    const agents = ctx.db
      .prepare("SELECT name FROM agents WHERE workflow_run = ? AND status != 'closed' ORDER BY id")
      .all(row.id) as unknown as { name: string }[];
    ctx.db
      .prepare(
        `UPDATE agents SET workflow_run = NULL, step_index = NULL,
           blocked_on = CASE WHEN blocked_on = target THEN NULL ELSE blocked_on END
         WHERE workflow_run = ?`,
      )
      .run(row.id);
    return {
      id: Number(row.id),
      name: row.name,
      agents: agents.map(({ name }) => name),
      next: stepsAfter(row.snapshot, Number(row.step_index)),
    };
  });
}
