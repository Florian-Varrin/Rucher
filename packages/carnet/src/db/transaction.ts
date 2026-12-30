import type { DatabaseSync } from 'node:sqlite';

let savepoints = 0;
let rollbacks = 0;

/** `total_changes()` does not go back on a rollback: this tells one happened. */
export const rollbackCount = () => rollbacks;

// Reentrant: inside an open transaction it runs under a savepoint, so a caught inner failure
// undoes only its own writes and the outer action still decides to commit or roll back.
export function transaction<T>(target: DatabaseSync | { db: DatabaseSync }, run: () => T): T {
  const db = 'db' in target ? target.db : target;
  if (db.isTransaction) {
    const name = `carnet_${++savepoints}`;
    db.exec(`SAVEPOINT ${name}`);
    try {
      const result = run();
      db.exec(`RELEASE ${name}`);
      return result;
    } catch (error) {
      rollbacks++;
      db.exec(`ROLLBACK TO ${name}`);
      db.exec(`RELEASE ${name}`);
      throw error;
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    rollbacks++;
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
