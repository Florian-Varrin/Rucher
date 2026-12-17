import type { DatabaseSync } from 'node:sqlite';

export interface Ctx {
  db: DatabaseSync;
  now: () => Date;
  // null: no workspace resolved, so nothing can be written for a session.
  workspace: string | null;
  documents: DocumentFiles;
}

/** What Carnet needs to know of the files its rows point to; Carnet never reads the disk. */
export interface DocumentFiles {
  /** The one spelling a reference is stored under; throws when it is no markdown file. */
  documentPath(path: string, cwd?: string, runDirectory?: string): string;
  /** Every stored spelling a path may have. */
  pathKeys(path: string, runDirectory?: string): string[];
  size(path: string): number | undefined;
  heading(path: string): string | null;
}

export function nowIso(ctx: Ctx): string {
  return ctx.now().toISOString();
}
