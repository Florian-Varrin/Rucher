import {
  type LaunchProposalFields,
  LaunchProposalFieldsSchema,
  type LaunchRequest,
  LaunchRequestSchema,
  RucherError,
  WORKFLOWS_REMOVED,
} from '@rucher/protocol';
import { fromJsonColumn } from './agent-json.ts';
import { type Ctx, nowIso } from './context.ts';

export type LaunchProposalStatus = 'requested' | 'ready' | 'launched' | 'dismissed';

export interface LaunchProposal {
  id: number;
  session: string;
  status: LaunchProposalStatus;
  request: LaunchRequest;
  // Null until the main has prepared it.
  fields: LaunchProposalFields | null;
  // Why the server did not launch it, when it made the proposal.
  problem: string | null;
  agentId: number | null;
  // When it was put off with Later.
  laterAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface LaunchProposalRow {
  id: number;
  session: string;
  status: LaunchProposalStatus;
  request: string;
  fields: string | null;
  problem: string | null;
  agent_id: number | null;
  later_at: string | null;
  created_at: string;
  updated_at: string;
}

// A step of a workflow run was saved with no kind of its own.
function lostRun(fields: LaunchProposalFields | null, stored: string | null): string | null {
  if (!fields || fields.kind || fields.preset) return null;
  if ((JSON.parse(stored!) as { workflowRun?: unknown }).workflowRun === undefined) return null;
  return `This proposal was a step of a workflow run. ${WORKFLOWS_REMOVED}. Dismiss it, or pick a kind`;
}

function toProposal(row: LaunchProposalRow): LaunchProposal | undefined {
  const request = fromJsonColumn(LaunchRequestSchema, row.request);
  if (!request) return undefined;
  const fields =
    row.fields === null ? null : fromJsonColumn(LaunchProposalFieldsSchema, row.fields);
  if (row.fields !== null && !fields) return undefined;
  return {
    id: Number(row.id),
    session: row.session,
    status: row.status,
    request,
    fields,
    problem: lostRun(fields, row.fields) ?? row.problem,
    agentId: row.agent_id === null ? null : Number(row.agent_id),
    laterAt: row.later_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function addLaunchRequest(
  ctx: Ctx,
  session: string,
  request: LaunchRequest,
): LaunchProposal {
  const at = nowIso(ctx);
  const result = ctx.db
    .prepare(
      `INSERT INTO launch_proposals (session, status, request, created_at, updated_at)
       VALUES (?, 'requested', ?, ?, ?)`,
    )
    .run(session, JSON.stringify(request), at, at);
  return requireLaunchProposal(ctx, session, Number(result.lastInsertRowid));
}

export function getLaunchProposal(
  ctx: Ctx,
  session: string,
  id: number,
): LaunchProposal | undefined {
  const row = ctx.db
    .prepare('SELECT * FROM launch_proposals WHERE id = ? AND session = ?')
    .get(id, session) as LaunchProposalRow | undefined;
  return row ? toProposal(row) : undefined;
}

export function requireLaunchProposal(ctx: Ctx, session: string, id: number): LaunchProposal {
  const row = ctx.db
    .prepare('SELECT * FROM launch_proposals WHERE id = ? AND session = ?')
    .get(id, session) as LaunchProposalRow | undefined;
  if (!row)
    throw new RucherError('LAUNCH_PROPOSAL_NOT_FOUND', `No launch proposal ${id} in this session`);
  const proposal = toProposal(row);
  if (!proposal) throw new RucherError('INVALID_JSON', `Launch proposal ${id} is unreadable`);
  return proposal;
}

function proposalsIn(
  ctx: Ctx,
  session: string,
  statuses: readonly LaunchProposalStatus[],
): LaunchProposal[] {
  const rows = ctx.db
    .prepare(
      `SELECT * FROM launch_proposals
       WHERE session = ? AND status IN (${statuses.map(() => '?').join(', ')}) ORDER BY id`,
    )
    .all(session, ...statuses) as unknown as LaunchProposalRow[];
  return rows.flatMap((row) => {
    const proposal = toProposal(row);
    return proposal ? [proposal] : [];
  });
}

/** The proposals still waiting: being prepared, or ready for the human. */
export function openLaunchProposals(ctx: Ctx, session: string): LaunchProposal[] {
  return proposalsIn(ctx, session, ['requested', 'ready']);
}

export function dismissedLaunchProposals(ctx: Ctx, session: string): LaunchProposal[] {
  return proposalsIn(ctx, session, ['dismissed']);
}

function setStatus(
  ctx: Ctx,
  proposal: LaunchProposal,
  status: LaunchProposalStatus,
  extra: { fields?: LaunchProposalFields; agentId?: number; problem?: string | null } = {},
): LaunchProposal {
  ctx.db
    .prepare(
      `UPDATE launch_proposals SET status = ?, fields = ?, agent_id = ?, problem = ?, updated_at = ? WHERE id = ?`,
    )
    .run(
      status,
      extra.fields
        ? JSON.stringify(extra.fields)
        : proposal.fields
          ? JSON.stringify(proposal.fields)
          : null,
      extra.agentId ?? proposal.agentId,
      extra.problem === undefined ? proposal.problem : extra.problem,
      nowIso(ctx),
      proposal.id,
    );
  return requireLaunchProposal(ctx, proposal.session, proposal.id);
}

function requireOpen(ctx: Ctx, session: string, id: number): LaunchProposal {
  const proposal = requireLaunchProposal(ctx, session, id);
  if (proposal.status === 'launched' || proposal.status === 'dismissed') {
    throw new RucherError(
      'LAUNCH_PROPOSAL_NOT_READY',
      `Launch proposal ${id} is already ${proposal.status}`,
    );
  }
  return proposal;
}

/** Stores what the main prepared; a proposal prepared again is replaced while it is still open. */
export function readyLaunchProposal(
  ctx: Ctx,
  session: string,
  id: number,
  fields: LaunchProposalFields,
  problem?: string,
): LaunchProposal {
  return setStatus(ctx, requireOpen(ctx, session, id), 'ready', {
    fields,
    problem: problem ?? null,
  });
}

export function dismissLaunchProposal(ctx: Ctx, session: string, id: number): LaunchProposal {
  return setStatus(ctx, requireOpen(ctx, session, id), 'dismissed');
}

/** A proposal the launch may carry out: ready, and still unlaunched. */
export function requireReadyLaunchProposal(ctx: Ctx, session: string, id: number): LaunchProposal {
  const proposal = requireLaunchProposal(ctx, session, id);
  if (proposal.status !== 'ready') {
    throw new RucherError(
      'LAUNCH_PROPOSAL_NOT_READY',
      `Launch proposal ${id} is ${proposal.status}, not ready to launch`,
    );
  }
  return proposal;
}

export function launchedLaunchProposal(
  ctx: Ctx,
  session: string,
  id: number,
  agentId: number,
): LaunchProposal {
  return setStatus(ctx, requireReadyLaunchProposal(ctx, session, id), 'launched', { agentId });
}

/** The agent an open proposal prepared was started another way. */
export function consumeLaunchProposal(
  ctx: Ctx,
  session: string,
  id: number,
  agentId: number,
): LaunchProposal {
  return setStatus(ctx, requireOpen(ctx, session, id), 'launched', { agentId });
}

export function putOffLaunchProposal(ctx: Ctx, session: string, id: number): LaunchProposal {
  const proposal = requireOpen(ctx, session, id);
  ctx.db
    .prepare('UPDATE launch_proposals SET later_at = ?, updated_at = ? WHERE id = ?')
    .run(nowIso(ctx), nowIso(ctx), proposal.id);
  return requireLaunchProposal(ctx, session, id);
}

export function dismissOpenLaunchProposals(ctx: Ctx, session: string): void {
  ctx.db
    .prepare(
      `UPDATE launch_proposals SET status = 'dismissed', updated_at = ?
       WHERE session = ? AND status IN ('requested', 'ready')`,
    )
    .run(nowIso(ctx), session);
}
