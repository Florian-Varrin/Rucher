import type { DatabaseSync } from 'node:sqlite';

function inTransaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function sessionWorkspaceName(db: DatabaseSync, sessionId: string): string | undefined {
  const row = db.prepare('SELECT workspace FROM sessions WHERE id = ?').get(sessionId) as
    | { workspace: string }
    | undefined;
  return row?.workspace;
}

export function archiveWorkspaceSessions(db: DatabaseSync, name: string, at: string): number {
  return inTransaction(db, () => {
    db.prepare(
      `UPDATE agents SET status = 'closed', updated_at = ?
       WHERE status != 'closed' AND session IN (SELECT id FROM sessions WHERE workspace = ?)`,
    ).run(at, name);
    return Number(
      db
        .prepare(
          `UPDATE sessions SET status = 'archived', last_active_at = ?
           WHERE workspace = ? AND status != 'archived'`,
        )
        .run(at, name).changes,
    );
  });
}

export function deleteWorkspaceNotes(db: DatabaseSync, name: string): number {
  return Number(db.prepare('DELETE FROM notes WHERE workspace = ?').run(name).changes);
}

export function workspaceSessionCounts(db: DatabaseSync): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT workspace, COUNT(*) AS count FROM sessions
       WHERE status != 'archived' GROUP BY workspace`,
    )
    .all() as { workspace: string; count: number }[];
  return new Map(rows.map((row) => [row.workspace, Number(row.count)]));
}

export function workspaceLastActive(db: DatabaseSync): Map<string, string> {
  const rows = db
    .prepare('SELECT workspace, MAX(last_active_at) AS at FROM sessions GROUP BY workspace')
    .all() as { workspace: string; at: string }[];
  return new Map(rows.map((row) => [row.workspace, row.at]));
}

// Not LIKE: a home path can hold _ or %, and the slash keeps workspace a from matching a-b.
function rewritePrefix(
  db: DatabaseSync,
  table: string,
  column: string,
  from: string,
  to: string,
): number {
  return Number(
    db
      .prepare(
        `UPDATE ${table} SET ${column} = ? || substr(${column}, length(?) + 1)
         WHERE ${column} = ? OR substr(${column}, 1, length(?) + 1) = ? || '/'`,
      )
      .run(to, from, from, from, from).changes,
  );
}

export function rewriteRunDirectory(db: DatabaseSync, from: string, to: string): number {
  return [
    ['sessions', 'cwd'],
    ['agents', 'report_path'],
    ['agents', 'sandbox'],
    ['events', 'link'],
  ].reduce((total, [table, column]) => total + rewritePrefix(db, table!, column!, from, to), 0);
}

export interface WorkspaceRowCounts {
  sessions: number;
  notes: number;
  activeDays: number;
}

export function workspaceRowCounts(db: DatabaseSync, name: string): WorkspaceRowCounts {
  const count = (table: string) =>
    Number(
      (
        db.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE workspace = ?`).get(name) as {
          total: number;
        }
      ).total,
    );
  return { sessions: count('sessions'), notes: count('notes'), activeDays: count('active_days') };
}

export interface RunningSessionRow {
  id: string;
  name: string | null;
  hostPid: number;
}

export function runningWorkspaceSessions(db: DatabaseSync, name: string): RunningSessionRow[] {
  const rows = db
    .prepare(
      `SELECT id, name, host_pid FROM sessions
       WHERE workspace = ? AND status = 'running' AND host_pid IS NOT NULL`,
    )
    .all(name) as { id: string; name: string | null; host_pid: number }[];
  return rows.map((row) => ({ id: row.id, name: row.name, hostPid: Number(row.host_pid) }));
}

export function renameWorkspaceRows(
  db: DatabaseSync,
  names: { from: string; to: string },
  runDirectories: { from: string; to: string },
): WorkspaceRowCounts & { paths: number } {
  return inTransaction(db, () => {
    const counts = workspaceRowCounts(db, names.from);
    for (const table of ['sessions', 'notes', 'active_days']) {
      db.prepare(`UPDATE ${table} SET workspace = ? WHERE workspace = ?`).run(names.to, names.from);
    }
    return { ...counts, paths: rewriteRunDirectory(db, runDirectories.from, runDirectories.to) };
  });
}
