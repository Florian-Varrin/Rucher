import type { DatabaseSync } from 'node:sqlite';
import type { AttachedTo } from './sessions.ts';
import { closeAgentsWhere } from './agents.ts';
import { transaction } from './db/transaction.ts';
import { skipStepsWhere } from './step-records.ts';
import { moveSessionSpecsToDetached } from './specs.ts';

export function sessionWorkspaceName(db: DatabaseSync, sessionId: string): string | undefined {
  const row = db.prepare('SELECT workspace FROM sessions WHERE id = ?').get(sessionId) as
    | { workspace: string }
    | undefined;
  return row?.workspace;
}

export function archiveWorkspaceSessions(db: DatabaseSync, name: string, at: string): number {
  return transaction(db, () => {
    closeAgentsWhere(db, 'session IN (SELECT id FROM sessions WHERE workspace = ?)', [name], at);
    skipStepsWhere(db, 'session IN (SELECT id FROM sessions WHERE workspace = ?)', [name], at);
    const sessions = db
      .prepare('SELECT id FROM sessions WHERE workspace = ? AND archived_at IS NULL')
      .all(name) as { id: string }[];
    for (const { id } of sessions) moveSessionSpecsToDetached(db, id, at);
    db.prepare(
      `UPDATE launch_proposals SET status = 'dismissed', updated_at = ?
       WHERE session IN (SELECT id FROM sessions WHERE workspace = ?)
         AND status IN ('requested', 'ready')`,
    ).run(at, name);
    return Number(
      db
        .prepare(
          `UPDATE sessions SET archived_at = ?, last_active_at = ?, pinned_at = NULL
           WHERE workspace = ? AND archived_at IS NULL`,
        )
        .run(at, at, name).changes,
    );
  });
}

export function workspaceSessionCounts(db: DatabaseSync): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT workspace, COUNT(*) AS count FROM sessions
       WHERE archived_at IS NULL GROUP BY workspace`,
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
        // An index is rebuilt at its next valid read, so the row in the way gives place.
        `UPDATE ${table === 'spec_indexes' ? 'OR REPLACE ' : ''}${table} SET ${column} = ? || substr(${column}, length(?) + 1)
         WHERE ${column} = ? OR substr(${column}, 1, length(?) + 1) = ? || '/'`,
      )
      .run(to, from, from, from, from).changes,
  );
}

const RUN_PATH_COLUMNS = [
  ['sessions', 'cwd'],
  ['agents', 'report_path'],
  ['agents', 'sandbox'],
  ['agents', 'isolated_space'],
  ['events', 'link'],
  ['reference_docs', 'path'],
  ['apply_repos', 'repo'],
  ['apply_locks', 'repo'],
  ['spec_folders', 'path'],
  ['spec_snapshots', 'folder'],
  ['spec_reads', 'folder'],
  ['spec_indexes', 'folder'],
] as const;

function movedPath(path: string, from: string, to: string): string | undefined {
  if (path === from) return to;
  if (path.startsWith(`${from}/`)) return to + path.slice(from.length);
  return undefined;
}

// Unique on workspace, path and index: keep the later detached_at when two paths become one.
function rewriteDetachedSpecPaths(db: DatabaseSync, from: string, to: string): number {
  const rows = db
    .prepare('SELECT id, workspace, path, index_file, detached_at FROM detached_specs')
    .all() as {
    id: number;
    workspace: string;
    path: string;
    index_file: string;
    detached_at: string;
  }[];
  let changed = 0;
  for (const row of rows) {
    const next = movedPath(row.path, from, to);
    if (next === undefined) continue;
    if (!db.prepare('SELECT 1 FROM detached_specs WHERE id = ?').get(row.id)) continue;
    const clash = db
      .prepare(
        `SELECT id, detached_at FROM detached_specs
         WHERE workspace = ? AND path = ? AND index_file = ? AND id != ?`,
      )
      .get(row.workspace, next, row.index_file, row.id) as
      | { id: number; detached_at: string }
      | undefined;
    if (clash && clash.detached_at > row.detached_at) {
      db.prepare('DELETE FROM detached_specs WHERE id = ?').run(row.id);
    } else {
      if (clash) db.prepare('DELETE FROM detached_specs WHERE id = ?').run(clash.id);
      db.prepare('UPDATE detached_specs SET path = ? WHERE id = ?').run(next, row.id);
    }
    changed += 1;
  }
  return changed;
}

function moveDetachedSpecsWorkspace(db: DatabaseSync, from: string, to: string): void {
  db.prepare(
    `INSERT INTO detached_specs (
       workspace, path, index_file, place, session_id, session_name, agent_name, detached_at, removed_at
     )
     SELECT ?, path, index_file, place, session_id, session_name, agent_name, detached_at, removed_at
     FROM detached_specs WHERE workspace = ?
     ON CONFLICT (workspace, path, index_file) DO UPDATE SET
       place = excluded.place,
       session_id = excluded.session_id,
       session_name = excluded.session_name,
       agent_name = excluded.agent_name,
       detached_at = excluded.detached_at,
       removed_at = excluded.removed_at
     WHERE excluded.detached_at >= detached_specs.detached_at`,
  ).run(to, from);
  db.prepare('DELETE FROM detached_specs WHERE workspace = ?').run(from);
}

// realFrom is realpath(from) taken before the directory moves. After the move, from is gone,
// and a row stored as that real path would miss the logical prefix.
export function rewriteRunDirectory(
  db: DatabaseSync,
  from: string,
  to: string,
  realFrom?: string,
): number {
  const rewrite = (prefix: string) =>
    RUN_PATH_COLUMNS.reduce(
      (total, [table, column]) => total + rewritePrefix(db, table, column, prefix, to),
      0,
    ) + rewriteDetachedSpecPaths(db, prefix, to);
  const rewritten = rewrite(from);
  return realFrom && realFrom !== from ? rewritten + rewrite(realFrom) : rewritten;
}

export interface WorkspaceRowCounts {
  sessions: number;
}

export function workspaceRowCounts(db: DatabaseSync, name: string): WorkspaceRowCounts {
  const row = db
    .prepare('SELECT COUNT(*) AS total FROM sessions WHERE workspace = ?')
    .get(name) as {
    total: number;
  };
  return { sessions: Number(row.total) };
}

export interface RunningSessionRow {
  id: string;
  name: string | null;
  harnessPid: number | null;
  attachedTo: AttachedTo | null;
}

export function runningWorkspaceSessions(db: DatabaseSync, name: string): RunningSessionRow[] {
  const rows = db
    .prepare(
      `SELECT id, name, harness_pid, attached_to FROM sessions
       WHERE workspace = ? AND status = 'running'
         AND (harness_pid IS NOT NULL OR attached_to IS NOT NULL)`,
    )
    .all(name) as {
    id: string;
    name: string | null;
    harness_pid: number | null;
    attached_to: string | null;
  }[];
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    harnessPid: row.harness_pid === null ? null : Number(row.harness_pid),
    attachedTo: row.attached_to === null ? null : (JSON.parse(row.attached_to) as AttachedTo),
  }));
}

export function renameWorkspaceRows(
  db: DatabaseSync,
  names: { from: string; to: string },
  runDirectories: { from: string; to: string },
  realFrom?: string,
): WorkspaceRowCounts & { paths: number } {
  return transaction(db, () => {
    const counts = workspaceRowCounts(db, names.from);
    db.prepare('UPDATE sessions SET workspace = ? WHERE workspace = ?').run(names.to, names.from);
    moveDetachedSpecsWorkspace(db, names.from, names.to);
    return {
      ...counts,
      paths: rewriteRunDirectory(db, runDirectories.from, runDirectories.to, realFrom),
    };
  });
}

export interface MergeRowsInput {
  names: { from: string; into: string };
  runDirectories: { from: string; into: string };
  // Old → new paths of what was renamed on collision, applied before the run directory rewrite.
  paths: ReadonlyMap<string, string>;
  realFrom?: string | undefined;
  // A repo of from known under another name in into: from's name → into's name.
  repos: ReadonlyMap<string, string>;
}

export function mergeWorkspaceRows(db: DatabaseSync, input: MergeRowsInput): WorkspaceRowCounts {
  const { from, into } = input.names;
  return transaction(db, () => {
    const counts = workspaceRowCounts(db, from);
    for (const [fromName, intoName] of input.repos) {
      db.prepare('UPDATE sessions SET repo = ? WHERE repo = ? AND workspace = ?').run(
        intoName,
        fromName,
        from,
      );
    }
    db.prepare('UPDATE sessions SET workspace = ? WHERE workspace = ?').run(into, from);
    moveDetachedSpecsWorkspace(db, from, into);
    const fromDirectory = input.runDirectories.from;
    for (const [oldPath, newPath] of input.paths) {
      // A row stored under the real path of a renamed file must follow the rename too.
      const realOld =
        input.realFrom && oldPath.startsWith(fromDirectory)
          ? input.realFrom + oldPath.slice(fromDirectory.length)
          : undefined;
      rewriteRunDirectory(db, oldPath, newPath, realOld);
    }
    rewriteRunDirectory(db, input.runDirectories.from, input.runDirectories.into, input.realFrom);
    return counts;
  });
}
