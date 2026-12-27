import { type PassedUp, PassedUpSchema, RucherError } from '@rucher/protocol';
import { type Ctx, nowIso } from './context.ts';

/** Marks an item that waits as passed up to the human; a later mark replaces it. */
export function passUp(
  ctx: Ctx,
  session: string,
  item: string,
  mark: { by: PassedUp['by']; why: string },
): void {
  const parsed = PassedUpSchema.safeParse({ ...mark, at: nowIso(ctx) });
  if (!parsed.success || !item) {
    throw new RucherError('INVALID_INPUT', 'Passing an item up needs the item, who and why');
  }
  const { by, why, at } = parsed.data;
  ctx.db
    .prepare(
      `INSERT INTO passed_up (session, item, by, why, at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (session, item) DO UPDATE SET by = excluded.by, why = excluded.why, at = excluded.at`,
    )
    .run(session, item, by, why, at);
}

/** By item id. */
export function listPassedUp(ctx: Ctx, session: string): Map<string, PassedUp> {
  const rows = ctx.db
    .prepare('SELECT item, by, why, at FROM passed_up WHERE session = ?')
    .all(session) as unknown as (PassedUp & { item: string })[];
  return new Map(rows.map(({ item, by, why, at }) => [item, { by, why, at }]));
}

export function dropPassedUp(ctx: Ctx, session: string, item: string): void {
  ctx.db.prepare('DELETE FROM passed_up WHERE session = ? AND item = ?').run(session, item);
}
