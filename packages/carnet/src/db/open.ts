import { DatabaseSync } from 'node:sqlite';
import { migrate } from './schema.ts';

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

export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000');
  if (path !== MEMORY_DB) useWal(db);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}
