import { mkdirSync, writeFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { rucherPaths } from '../paths.ts';

export function backupsDirectory(env?: NodeJS.ProcessEnv): string {
  return join(rucherPaths(env).state, 'backups');
}

export function backupFolder(
  operation: string,
  name: string,
  at: Date,
  env?: NodeJS.ProcessEnv,
): string {
  const stamp = at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  return join(backupsDirectory(env), `${stamp}-${operation}-${name}`);
}

export function writeBackup(db: DatabaseSync, folder: string, plan: unknown): void {
  mkdirSync(folder, { recursive: true });
  db.prepare('VACUUM INTO ?').run(join(folder, 'carnet.db'));
  writeFileSync(join(folder, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
}
