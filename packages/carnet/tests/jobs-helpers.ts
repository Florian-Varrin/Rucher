import { DatabaseSync } from 'node:sqlite';
import { type Ctx, MEMORY_DB, migrate } from '../src/index.ts';

export const AT = '2026-12-22T00:00:00.000Z';

export function databaseAt(version?: number): DatabaseSync {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, version);
  return db;
}

export function addSession(db: DatabaseSync, id: string): void {
  db.prepare(
    `INSERT INTO sessions (id, workspace, kind, status, interface, mode, created_at, last_active_at)
     VALUES (?, 'shop', 'temp', 'idle', 'rucher', 'server', ?, ?)`,
  ).run(id, AT, AT);
}

export function addAgent(
  db: DatabaseSync,
  session: string,
  name: string,
  fields: { status?: string; target?: string; run?: number; task?: string } = {},
): number {
  const result = db
    .prepare(
      `INSERT INTO agents (session, name, task, status, kind, kind_def, target, started_at, updated_at)
       VALUES (?, ?, ?, ?, 'implement', '{}', ?, ?, ?)`,
    )
    .run(
      session,
      name,
      fields.task ?? `${name} task`,
      fields.status ?? 'running',
      fields.target ?? null,
      AT,
      AT,
    );
  const id = Number(result.lastInsertRowid);
  // The column only exists before schema v58.
  if (fields.run !== undefined) {
    db.prepare('UPDATE agents SET workflow_run = ? WHERE id = ?').run(fields.run, id);
  }
  return id;
}

export function addRun(db: DatabaseSync, session: string, status = 'running'): number {
  const result = db
    .prepare(
      `INSERT INTO workflow_runs (session, name, snapshot, step_index, status, started_at, updated_at)
       VALUES (?, 'feature', '{}', 0, ?, ?, ?)`,
    )
    .run(session, status, AT, AT);
  return Number(result.lastInsertRowid);
}

export function testContext(db: DatabaseSync, clock: { at: string } = { at: AT }): Ctx {
  return {
    db,
    now: () => new Date(clock.at),
    workspace: 'shop',
    documents: {
      documentPath: (path) => path,
      pathKeys: (path) => [path],
      size: () => 0,
      heading: () => null,
    },
  };
}
