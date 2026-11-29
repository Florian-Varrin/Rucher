import type { DatabaseSync } from 'node:sqlite';

export interface Ctx {
  db: DatabaseSync;
  now: () => Date;
  // null: no workspace resolved, so nothing can be written for a session.
  workspace: string | null;
}

export function nowIso(ctx: Ctx): string {
  return ctx.now().toISOString();
}
