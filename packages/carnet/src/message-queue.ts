import { randomUUID } from 'node:crypto';
import { ChatImageSchema, type RunnerInput } from '@rucher/protocol';
import { z } from 'zod';
import { fromJsonColumn, toJsonColumn } from './agent-json.ts';
import { type Ctx, nowIso } from './context.ts';
import { transaction } from './db/transaction.ts';

export type QueuedMessageKind = 'message' | 'server' | 'wake';

export type QueuedMessageState = 'queued' | 'forced' | 'read' | 'withdrawn' | 'failed';

export type QueuedImages = NonNullable<RunnerInput['images']>;

const images = z.array(ChatImageSchema);

export interface QueuedMessage {
  id: string;
  session: string;
  kind: QueuedMessageKind;
  text: string;
  // Gone once the message is no longer waiting.
  images: QueuedImages | null;
  label: string | null;
  state: QueuedMessageState;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface EnqueueMessageInput {
  id?: string | undefined;
  kind: QueuedMessageKind;
  text: string;
  images?: QueuedImages | undefined;
  label?: string | undefined;
  state?: 'queued' | 'forced' | undefined;
}

interface QueuedMessageRow {
  id: string;
  session: string;
  kind: QueuedMessageKind;
  text: string;
  images: string | null;
  label: string | null;
  state: QueuedMessageState;
  position: number;
  created_at: string;
  updated_at: string;
}

const WAITING = "state IN ('queued', 'forced')";

function toMessage(row: QueuedMessageRow): QueuedMessage {
  return {
    id: row.id,
    session: row.session,
    kind: row.kind,
    text: row.text,
    images: fromJsonColumn(images, row.images),
    label: row.label,
    state: row.state,
    position: Number(row.position),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function imagesColumn(value: QueuedImages | undefined): string | null {
  return value?.length ? toJsonColumn(images, value as z.infer<typeof images>, 'images') : null;
}

export function getQueuedMessage(ctx: Ctx, id: string): QueuedMessage | undefined {
  const row = ctx.db.prepare('SELECT * FROM message_queue WHERE id = ?').get(id) as
    | QueuedMessageRow
    | undefined;
  return row && toMessage(row);
}

export function enqueueMessage(
  ctx: Ctx,
  session: string,
  input: EnqueueMessageInput,
): QueuedMessage {
  return transaction(ctx, () => {
    const id = input.id ?? randomUUID();
    const at = nowIso(ctx);
    ctx.db
      .prepare(
        `INSERT INTO message_queue
           (id, session, kind, text, images, label, state, position, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?,
           (SELECT COALESCE(MAX(position), 0) + 1 FROM message_queue WHERE session = ?), ?, ?)`,
      )
      .run(
        id,
        session,
        input.kind,
        input.text,
        imagesColumn(input.images),
        input.label ?? null,
        input.state ?? 'queued',
        session,
        at,
        at,
      );
    return getQueuedMessage(ctx, id) as QueuedMessage;
  });
}

// Undefined images keep those of the message; an empty list removes them. False once it is no
// longer queued.
export function editMessage(ctx: Ctx, id: string, text: string, replaced?: QueuedImages): boolean {
  const result = ctx.db
    .prepare(
      `UPDATE message_queue SET text = ?, images = CASE WHEN ? THEN ? ELSE images END,
         updated_at = ?
       WHERE id = ? AND state = 'queued'`,
    )
    .run(text, replaced === undefined ? 0 : 1, imagesColumn(replaced), nowIso(ctx), id);
  return Number(result.changes) > 0;
}

// False when the message no longer waits: a read, withdrawn or failed one never moves again.
export function moveMessage(ctx: Ctx, id: string, state: QueuedMessageState): boolean {
  const result = ctx.db
    .prepare(
      `UPDATE message_queue SET state = ?, images = CASE WHEN ? THEN images END, updated_at = ?
       WHERE id = ? AND ${WAITING}`,
    )
    .run(state, state === 'queued' || state === 'forced' ? 1 : 0, nowIso(ctx), id);
  return Number(result.changes) > 0;
}

export function requeueFirst(ctx: Ctx, id: string): boolean {
  const result = ctx.db
    .prepare(
      `UPDATE message_queue SET state = 'queued', updated_at = ?,
         position = (SELECT MIN(other.position) - 1 FROM message_queue other
           WHERE other.session = message_queue.session AND other.${WAITING})
       WHERE id = ? AND ${WAITING}`,
    )
    .run(nowIso(ctx), id);
  return Number(result.changes) > 0;
}

// What the user themself wrote to the session, newest first.
export function typedMessages(
  ctx: Ctx,
  session: string,
): { id: string; text: string; at: string }[] {
  return ctx.db
    .prepare(
      `SELECT id, text, created_at AS at FROM message_queue
       WHERE session = ? AND kind = 'message' AND state IN ('queued', 'forced', 'read')
       ORDER BY rowid DESC`,
    )
    .all(session) as unknown as { id: string; text: string; at: string }[];
}

// The messages still waiting, queued or forced, in the order they go out.
export function queuedMessages(ctx: Ctx, session: string): QueuedMessage[] {
  const rows = ctx.db
    .prepare(
      `SELECT * FROM message_queue WHERE session = ? AND ${WAITING} ORDER BY position, rowid`,
    )
    .all(session) as unknown as QueuedMessageRow[];
  return rows.map(toMessage);
}
