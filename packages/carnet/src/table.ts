import { RucherError } from '@rucher/protocol';
import { type Ctx, nowIso } from './context.ts';
import { type UserActionStatus, isUserActionStatus } from './status/model.ts';
import { sanitizeNote } from './status/note.ts';

export interface TableItem {
  session: string;
  text: string;
  status: UserActionStatus | null;
  updatedAt: string;
}

export interface SetTableInput {
  text: string;
  status?: UserActionStatus | undefined;
}

interface TableRow {
  session: string;
  text: string;
  status: UserActionStatus | null;
  updated_at: string;
}

function toItem(row: TableRow): TableItem {
  return { session: row.session, text: row.text, status: row.status, updatedAt: row.updated_at };
}

export function tableIsAbout(item: TableItem | undefined | null, name: string): boolean {
  const text = item?.text;
  return text?.startsWith(name) === true && !/[\w-]/.test(text.charAt(name.length));
}

export function getTable(ctx: Ctx, session: string): TableItem | undefined {
  const row = ctx.db.prepare('SELECT * FROM table_items WHERE session = ?').get(session) as
    | TableRow
    | undefined;
  return row && toItem(row);
}

export function setTable(ctx: Ctx, session: string, input: SetTableInput): TableItem {
  if (input.status !== undefined && !isUserActionStatus(input.status)) {
    throw new RucherError('INVALID_STATUS', `Invalid table status "${String(input.status)}"`);
  }
  ctx.db
    .prepare(
      `INSERT INTO table_items (session, text, status, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(session) DO UPDATE SET text = excluded.text, status = excluded.status,
         updated_at = excluded.updated_at`,
    )
    .run(session, sanitizeNote(input.text), input.status ?? null, nowIso(ctx));
  return getTable(ctx, session) as TableItem;
}

export function clearTable(ctx: Ctx, session: string): void {
  ctx.db.prepare('DELETE FROM table_items WHERE session = ?').run(session);
}
