import {
  type LaunchCardFields,
  LaunchCardFieldsSchema,
  type LaunchRequest,
  LaunchRequestSchema,
  RucherError,
} from '@rucher/protocol';
import { fromJsonColumn } from './agent-json.ts';
import { type Ctx, nowIso } from './context.ts';

export type LaunchCardStatus = 'requested' | 'ready' | 'launched' | 'dismissed';

export interface LaunchCard {
  id: number;
  session: string;
  status: LaunchCardStatus;
  request: LaunchRequest;
  // Null until the main has prepared it.
  card: LaunchCardFields | null;
  agentId: number | null;
  createdAt: string;
}

interface LaunchCardRow {
  id: number;
  session: string;
  status: LaunchCardStatus;
  request: string;
  card: string | null;
  agent_id: number | null;
  created_at: string;
}

function toCard(row: LaunchCardRow): LaunchCard | undefined {
  const request = fromJsonColumn(LaunchRequestSchema, row.request);
  if (!request) return undefined;
  const card = row.card === null ? null : fromJsonColumn(LaunchCardFieldsSchema, row.card);
  if (row.card !== null && !card) return undefined;
  return {
    id: Number(row.id),
    session: row.session,
    status: row.status,
    request,
    card,
    agentId: row.agent_id === null ? null : Number(row.agent_id),
    createdAt: row.created_at,
  };
}

export function addLaunchRequest(ctx: Ctx, session: string, request: LaunchRequest): LaunchCard {
  const at = nowIso(ctx);
  const result = ctx.db
    .prepare(
      `INSERT INTO launch_cards (session, status, request, created_at, updated_at)
       VALUES (?, 'requested', ?, ?, ?)`,
    )
    .run(session, JSON.stringify(request), at, at);
  return requireLaunchCard(ctx, session, Number(result.lastInsertRowid));
}

export function getLaunchCard(ctx: Ctx, session: string, id: number): LaunchCard | undefined {
  const row = ctx.db
    .prepare('SELECT * FROM launch_cards WHERE id = ? AND session = ?')
    .get(id, session) as LaunchCardRow | undefined;
  return row ? toCard(row) : undefined;
}

export function requireLaunchCard(ctx: Ctx, session: string, id: number): LaunchCard {
  const row = ctx.db
    .prepare('SELECT * FROM launch_cards WHERE id = ? AND session = ?')
    .get(id, session) as LaunchCardRow | undefined;
  if (!row) throw new RucherError('LAUNCH_CARD_NOT_FOUND', `No launch card ${id} in this session`);
  const card = toCard(row);
  if (!card) throw new RucherError('INVALID_JSON', `Launch card ${id} is unreadable`);
  return card;
}

/** The cards still waiting: being prepared, or ready for the human. */
export function openLaunchCards(ctx: Ctx, session: string): LaunchCard[] {
  const rows = ctx.db
    .prepare(
      `SELECT * FROM launch_cards WHERE session = ? AND status IN ('requested', 'ready') ORDER BY id`,
    )
    .all(session) as unknown as LaunchCardRow[];
  return rows.flatMap((row) => {
    const card = toCard(row);
    return card ? [card] : [];
  });
}

export function hasReadyLaunchCard(ctx: Ctx, session: string): boolean {
  return openLaunchCards(ctx, session).some((card) => card.status === 'ready');
}

function setStatus(
  ctx: Ctx,
  card: LaunchCard,
  status: LaunchCardStatus,
  extra: { card?: LaunchCardFields; agentId?: number } = {},
): LaunchCard {
  ctx.db
    .prepare(
      `UPDATE launch_cards SET status = ?, card = ?, agent_id = ?, updated_at = ? WHERE id = ?`,
    )
    .run(
      status,
      extra.card ? JSON.stringify(extra.card) : card.card ? JSON.stringify(card.card) : null,
      extra.agentId ?? card.agentId,
      nowIso(ctx),
      card.id,
    );
  return requireLaunchCard(ctx, card.session, card.id);
}

function requireOpen(ctx: Ctx, session: string, id: number): LaunchCard {
  const card = requireLaunchCard(ctx, session, id);
  if (card.status === 'launched' || card.status === 'dismissed') {
    throw new RucherError('LAUNCH_CARD_NOT_READY', `Launch card ${id} is already ${card.status}`);
  }
  return card;
}

/** Stores what the main prepared; a card prepared again is replaced while it is still open. */
export function readyLaunchCard(
  ctx: Ctx,
  session: string,
  id: number,
  fields: LaunchCardFields,
): LaunchCard {
  return setStatus(ctx, requireOpen(ctx, session, id), 'ready', { card: fields });
}

export function dismissLaunchCard(ctx: Ctx, session: string, id: number): LaunchCard {
  return setStatus(ctx, requireOpen(ctx, session, id), 'dismissed');
}

/** A card the launch may carry out: ready, and still unlaunched. */
export function requireReadyLaunchCard(ctx: Ctx, session: string, id: number): LaunchCard {
  const card = requireLaunchCard(ctx, session, id);
  if (card.status !== 'ready') {
    throw new RucherError(
      'LAUNCH_CARD_NOT_READY',
      `Launch card ${id} is ${card.status}, not ready to launch`,
    );
  }
  return card;
}

export function launchedLaunchCard(
  ctx: Ctx,
  session: string,
  id: number,
  agentId: number,
): LaunchCard {
  return setStatus(ctx, requireReadyLaunchCard(ctx, session, id), 'launched', { agentId });
}

export function dismissOpenLaunchCards(ctx: Ctx, session: string): void {
  ctx.db
    .prepare(
      `UPDATE launch_cards SET status = 'dismissed', updated_at = ?
       WHERE session = ? AND status IN ('requested', 'ready')`,
    )
    .run(nowIso(ctx), session);
}
