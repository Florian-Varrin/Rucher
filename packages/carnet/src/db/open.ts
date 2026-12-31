import { RucherError } from '@rucher/protocol';
import { delimiter, isAbsolute, relative, resolve } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { migrate, migrations, schemaVersion } from './schema.ts';

export const MEMORY_DB = ':memory:';

// WAL persists in the file, so only a new database switches. SQLite skips the busy handler for
// that switch, so processes creating the file together retry it briefly.
function useWal(db: DatabaseSync): void {
  const mode = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
  if (mode.journal_mode === 'wal') return;
  for (let attempt = 1; ; attempt += 1) {
    try {
      db.exec('PRAGMA journal_mode = WAL');
      return;
    } catch (error) {
      if (attempt >= 50 || !String(error).includes('database is locked')) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

/** A test only opens a database of its run's temporary folder, whatever path it computed. */
export function refuseOutsideTests(path: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!env.VITEST || path === MEMORY_DB) return;
  const roots = (env.CARNET_TEST_ROOT ?? '').split(delimiter).filter(Boolean);
  const inside = roots.some((root) => {
    const rest = relative(root, resolve(path));
    return !rest.startsWith('..') && !isAbsolute(rest);
  });
  if (inside) return;
  throw new RucherError(
    'CARNET_REFUSED',
    `A test tried to open the Carnet database ${path}, outside its temporary folder.`,
    'Give the test an env whose RUCHER_HOME is a folder made under tmpdir(), and run it from its package.',
  );
}

export const KEPT_STATEMENTS = 2000;

/**
 * Compiles a SQL text once while it stays among the `limit` last used; a prepare with options
 * stays out of the cache.
 */
export function reuseStatements(db: DatabaseSync, limit = KEPT_STATEMENTS): DatabaseSync {
  const prepare = db.prepare.bind(db);
  const statements = new Map<string, StatementSync>();
  let version: StatementSync | undefined;
  let seen: unknown;

  // node:sqlite counts the columns before the step that recompiles a statement, so a `*` kept
  // across a schema change fails once, or misses a column.
  function followSchema(): void {
    version ??= prepare('PRAGMA schema_version');
    const current = (version.get() as { schema_version: number }).schema_version;
    if (current === seen) return;
    statements.clear();
    // Only a step makes the connection load the new schema.
    prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get();
    seen = current;
  }

  db.prepare = (sql, ...options) => {
    if (options.length > 0) return prepare(sql, ...options);
    if (!db.isOpen) {
      // Closing finalized them: preparing again throws the closed-database error.
      statements.clear();
      version = seen = undefined;
    } else if (sql.includes('*')) followSchema();
    let statement = statements.get(sql);
    if (statement) statements.delete(sql);
    else statement = prepare(sql);
    statements.set(sql, statement);
    if (statements.size > limit) statements.delete(statements.keys().next().value!);
    return statement;
  };
  return db;
}

export interface OpenDatabaseOptions {
  /** Called before an existing or new file is migrated; throwing leaves it as it is. */
  beforeMigration?: (db: DatabaseSync, from: number, to: number) => void;
}

function checkMigration(db: DatabaseSync, path: string, options: OpenDatabaseOptions): void {
  const from = schemaVersion(db);
  const to = migrations.length;
  if (path === MEMORY_DB || from >= to) return;
  if (options.beforeMigration) return options.beforeMigration(db, from, to);
  if (from === 0) return;
  throw new RucherError(
    'CARNET_REFUSED',
    `The Carnet database ${path} needs a migration from v${from} to v${to}, and nothing guards it.`,
  );
}

export function openDatabase(path: string, options: OpenDatabaseOptions = {}): DatabaseSync {
  refuseOutsideTests(path);
  const db = reuseStatements(new DatabaseSync(path));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    checkMigration(db, path, options);
    if (path !== MEMORY_DB) useWal(db);
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
