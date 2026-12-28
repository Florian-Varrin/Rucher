import { PERMISSION_ACTS, type PermissionAct, RucherError } from '@rucher/protocol';
import { type Ctx, nowIso } from './context.ts';
import { transaction } from './db/transaction.ts';

export type PermissionEnd = 'cancelled' | 'done' | 'closed' | 'archived';

export interface Permission {
  id: number;
  session: string;
  // Null: it waits for the next job.
  job: number | null;
  acts: PermissionAct[];
  words: string;
  // The message of the user the words were read in.
  message: string;
  createdAt: string;
  ended: PermissionEnd | null;
  endedAt: string | null;
}

interface PermissionRow {
  id: number;
  session: string;
  job: number | null;
  acts: string;
  words: string;
  message: string;
  created_at: string;
  ended: PermissionEnd | null;
  ended_at: string | null;
}

function toPermission(row: PermissionRow): Permission {
  const acts = JSON.parse(row.acts) as string[];
  return {
    id: Number(row.id),
    session: row.session,
    job: row.job === null ? null : Number(row.job),
    acts: PERMISSION_ACTS.filter((act) => acts.includes(act)),
    words: row.words,
    message: row.message,
    createdAt: row.created_at,
    ended: row.ended,
    endedAt: row.ended_at,
  };
}

/** Every permission of a session, the ended ones included, oldest first. */
export function listPermissions(ctx: Ctx, session: string): Permission[] {
  const rows = ctx.db
    .prepare('SELECT * FROM permissions WHERE session = ? ORDER BY id')
    .all(session) as unknown as PermissionRow[];
  return rows.map(toPermission);
}

/**
 * When a job of the session last ended: among all of them, or, for one job, its own ends and those
 * of the jobs that ended before it was opened.
 */
export function lastEndBefore(ctx: Ctx, session: string, job: number | null): string | undefined {
  const { at } = ctx.db
    .prepare(
      `WITH ends(job, at) AS (
         SELECT json_extract(payload, '$.job'), at FROM events
         WHERE session = :session AND type = 'job_done'
         UNION ALL
         SELECT id, updated_at FROM jobs WHERE session = :session AND state = 'closed'
       )
       SELECT MAX(at) AS at FROM ends
       WHERE :job IS NULL OR job = :job
         OR at <= (SELECT created_at FROM jobs WHERE id = :job)`,
    )
    .get({ session, job }) as { at: string | null };
  return at ?? undefined;
}

export function addPermission(
  ctx: Ctx,
  session: string,
  input: Pick<Permission, 'job' | 'acts' | 'words' | 'message'>,
): Permission {
  return transaction(ctx, () => {
    const { lastInsertRowid } = ctx.db
      .prepare(
        `INSERT INTO permissions (session, job, acts, words, message, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(session, input.job, JSON.stringify(input.acts), input.words, input.message, nowIso(ctx));
    const id = Number(lastInsertRowid);
    return listPermissions(ctx, session).find((one) => one.id === id)!;
  });
}

/** One its job's close ended may still be cancelled: the push of that job's commit may be under way. */
export function cancelPermission(ctx: Ctx, session: string, id: number): Permission {
  return transaction(ctx, () => {
    const { changes } = ctx.db
      .prepare(
        `UPDATE permissions SET ended = 'cancelled', ended_at = ?
         WHERE id = ? AND session = ? AND (ended IS NULL OR ended = 'closed')`,
      )
      .run(nowIso(ctx), id, session);
    if (!Number(changes)) {
      throw new RucherError('PENDING_GONE', `permission ${id} no longer holds`);
    }
    return listPermissions(ctx, session).find((one) => one.id === id)!;
  });
}
