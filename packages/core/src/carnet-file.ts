import { RucherError } from '@rucher/protocol';
import { MEMORY_DB, openDatabase, refuseOutsideTests, schemaVersion } from '@rucher/carnet';
import {
  backupFolder,
  exists,
  mkdir,
  realDatabasePaths,
  realPath,
  removeFile,
} from '@rucher/system';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

// Written in the package's folder by the release workflows only, so a build made anywhere else,
// packed or not, is unpublished.
const PUBLISHED = fileURLToPath(new URL('../published.json', import.meta.url));

function canonical(path: string): string {
  return exists(path) ? realPath(path) : join(realPath(dirname(path)), basename(path));
}

function isReal(path: string): boolean {
  return realDatabasePaths().some((real) => canonical(real) === canonical(path));
}

function refuseUnpublished(path: string, from: number, to: number, env: NodeJS.ProcessEnv): void {
  // Naming the version keeps a permission left in a shell from covering the next migration.
  if (env.RUCHER_MIGRATE_REAL === String(to)) return;
  throw new RucherError(
    'CARNET_REFUSED',
    `This rucher is an unpublished build: it refused to migrate your real Carnet database ${path} from v${from} to v${to}, which the installed rucher could no longer open.`,
    'Run it on a test home instead: RUCHER_HOME=$(mktemp -d) rucher ...',
  );
}

function checkCopy(db: DatabaseSync, file: string, from: number): void {
  const copy = new DatabaseSync(file, { readOnly: true });
  try {
    const { integrity_check: found } = copy.prepare('PRAGMA integrity_check').get() as {
      integrity_check: string;
    };
    if (found !== 'ok') throw new Error(`the copy is damaged: ${found}`);
    const version = schemaVersion(copy);
    // Another process may have migrated since, after a copy of its own.
    if (version !== from && schemaVersion(db) === from) {
      throw new Error(`the copy is at v${version}, not v${from}`);
    }
  } finally {
    copy.close();
  }
}

function copyBefore(
  db: DatabaseSync,
  path: string,
  from: number,
  to: number,
  env: NodeJS.ProcessEnv,
): void {
  const folder = backupFolder('migration', `v${from}-v${to}-${process.pid}`, new Date(), env);
  const file = join(folder, 'carnet.db');
  try {
    mkdir(folder, { recursive: true });
    db.prepare('VACUUM INTO ?').run(file);
    checkCopy(db, file, from);
  } catch (error) {
    if (exists(folder)) removeFile(file);
    throw new RucherError(
      'CARNET_REFUSED',
      `The Carnet database ${path} was not migrated from v${from} to v${to}: its copy to ${file} failed (${(error as Error).message}).`,
      'Free some space or fix that folder, then run rucher again.',
    );
  }
}

export function publishedBuild(): boolean {
  return exists(PUBLISHED);
}

export function openCarnetFile(
  path: string,
  env: NodeJS.ProcessEnv,
  published = publishedBuild(),
): DatabaseSync {
  refuseOutsideTests(path);
  if (path !== MEMORY_DB) mkdir(dirname(path), { recursive: true });
  return openDatabase(path, {
    beforeMigration: (db, from, to) => {
      if (!published && isReal(path)) refuseUnpublished(path, from, to, env);
      if (from > 0) copyBefore(db, path, from, to, env);
    },
  });
}
