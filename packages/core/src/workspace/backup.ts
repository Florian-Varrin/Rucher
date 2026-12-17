import { mkdirSync, writeFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

export function writeBackup(db: DatabaseSync, folder: string, plan: unknown): void {
  mkdirSync(folder, { recursive: true });
  db.prepare('VACUUM INTO ?').run(join(folder, 'carnet.db'));
  writeFileSync(join(folder, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
}
