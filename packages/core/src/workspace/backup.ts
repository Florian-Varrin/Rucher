import { mkdir, writeFile } from '@rucher/system';
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

export function writeBackup(db: DatabaseSync, folder: string, plan: unknown): void {
  mkdir(folder, { recursive: true });
  db.prepare('VACUUM INTO ?').run(join(folder, 'carnet.db'));
  writeFile(join(folder, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
}
