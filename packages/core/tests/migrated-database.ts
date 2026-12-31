import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MEMORY_DB, openDatabase, refuseOutsideTests, reuseStatements } from '@rucher/carnet';
import { databasePath } from '@rucher/system';

let image: Uint8Array | undefined;

// Copied, since running every migration costs more than most tests do.
function migrated(): Uint8Array {
  if (!image) {
    const db = openDatabase(MEMORY_DB);
    image = db.serialize();
    db.close();
  }
  return image;
}

export function memoryDatabase(): DatabaseSync {
  const db = reuseStatements(new DatabaseSync(MEMORY_DB));
  db.deserialize(migrated());
  // As openDatabase sets them.
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

/** Gives the home of `env` its database, unless it has one. */
export function seedDatabase(env: NodeJS.ProcessEnv): void {
  const path = databasePath(env);
  refuseOutsideTests(path);
  if (existsSync(path)) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, migrated());
}
