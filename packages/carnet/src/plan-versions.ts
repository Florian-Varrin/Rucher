import { RucherError } from '@rucher/protocol';
import { getAgentById } from './agents.ts';
import { type Ctx, nowIso } from './context.ts';
import { listPlanSteps } from './job-steps.ts';
import { transaction } from './db/transaction.ts';

export type PlanAuthor = 'agent' | 'supervisor' | 'session';

export interface PlanVersion {
  id: number;
  agentId: number;
  n: number;
  author: PlanAuthor;
  content: string;
  frozenAt: string | null;
  createdAt: string;
}

interface PlanVersionRow {
  id: number;
  agent_id: number;
  n: number;
  author: PlanAuthor;
  content: string;
  frozen_at: string | null;
  created_at: string;
}

function toVersion(row: PlanVersionRow): PlanVersion {
  return {
    id: Number(row.id),
    agentId: Number(row.agent_id),
    n: Number(row.n),
    author: row.author,
    content: row.content,
    frozenAt: row.frozen_at,
    createdAt: row.created_at,
  };
}

export function latestPlan(ctx: Ctx, agentId: number): PlanVersion | undefined {
  const row = ctx.db
    .prepare('SELECT * FROM plan_versions WHERE agent_id = ? ORDER BY n DESC LIMIT 1')
    .get(agentId) as PlanVersionRow | undefined;
  return row && toVersion(row);
}

// Oldest first.
export function listPlanVersions(ctx: Ctx, agentId: number): PlanVersion[] {
  const rows = ctx.db
    .prepare('SELECT * FROM plan_versions WHERE agent_id = ? ORDER BY n')
    .all(agentId) as unknown as PlanVersionRow[];
  return rows.map(toVersion);
}

// `base` is the version the content was written from, 0 when there was none. An approved plan takes
// no edit, only a new deliverable of its agent, unless its steps are in a job and can be amended.
export function savePlanVersion(
  ctx: Ctx,
  agentId: number,
  author: PlanAuthor,
  content: string,
  base: number,
): PlanVersion {
  return transaction(ctx, () => {
    if (!getAgentById(ctx, agentId)) {
      throw new RucherError('AGENT_NOT_FOUND', `No agent with id ${agentId}`);
    }
    const latest = latestPlan(ctx, agentId);
    if (latest?.frozenAt && author !== 'agent' && !listPlanSteps(ctx, agentId).length) {
      throw new RucherError('PLAN_FROZEN', `The plan is approved at version ${latest.n}`);
    }
    if (base !== (latest?.n ?? 0)) {
      const version = latest?.n ?? 0;
      throw new RucherError(
        'PLAN_CHANGED',
        `The plan changed: it is now at version ${version}`,
        undefined,
        { version, content: latest?.content ?? '' },
      );
    }
    ctx.db
      .prepare(
        `INSERT INTO plan_versions (agent_id, n, author, content, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(agentId, base + 1, author, content, nowIso(ctx));
    return latestPlan(ctx, agentId) as PlanVersion;
  });
}

// Freezes the latest version, keeping the date of the first approval. Undefined with no version.
export function freezePlan(ctx: Ctx, agentId: number): PlanVersion | undefined {
  const latest = latestPlan(ctx, agentId);
  if (!latest || latest.frozenAt) return latest;
  ctx.db.prepare('UPDATE plan_versions SET frozen_at = ? WHERE id = ?').run(nowIso(ctx), latest.id);
  return latestPlan(ctx, agentId);
}
