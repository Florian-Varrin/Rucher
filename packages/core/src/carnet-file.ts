import { RucherError } from '@rucher/protocol';
import {
  MEMORY_DB,
  migrations as schemaMigrations,
  openDatabase,
  refuseOutsideTests,
  schemaVersion,
} from '@rucher/carnet';
import {
  backupFolder,
  backupsDirectory,
  exists,
  lstat,
  mkdir,
  readdirEntries,
  readFile,
  realDatabasePaths,
  realPath,
  removeEmptyFolder,
  removeFile,
  runningServer,
  writeFile,
} from '@rucher/system';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

// Written in the package's folder by the release workflows only, so a build made anywhere else,
// packed or not, is unpublished.
const PUBLISHED = fileURLToPath(new URL('../published.json', import.meta.url));

const COPY = 'carnet.db';
const MARKER = 'made-for-migration.json';
const COPY_FOLDER = /^\d{8}T\d{6}Z-migration-v\d+-v\d+-\d+$/;
const KEPT_MIGRATIONS = 5;
export const CARNET_SCHEMA_VERSION = schemaMigrations.length;

interface Mark {
  madeBy: 'rucher';
  operation: 'migration';
  at: string;
  from: number;
  to: number;
  size: number;
  mtimeMs: number;
  /** When the migration was over. */
  done: string;
}

interface MigrationCopy {
  folder: string;
  mark: Omit<Mark, 'done'>;
  /** False when another process migrated the database before it was copied. */
  isBefore: boolean;
}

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

// A server built for an older schema breaks once its database is migrated.
function refuseUnderOlderServer(to: number, env: NodeJS.ProcessEnv): void {
  const server = runningServer(env);
  if (!server || server.updating || server.pid === process.pid) return;
  if (server.schema !== undefined && server.schema >= to) return;
  // In the message, not in a hint: hooks and MCP results only show the message.
  throw new RucherError(
    'CARNET_REFUSED',
    `An older Rucher server is still running (pid ${server.pid}), so the Carnet database was left untouched. Run \`rucher server stop --force\` (it closes the open sessions, \`rucher resume\` reopens them), then try again once \`rucher server status\` says \`not running\`.`,
  );
}

function checkCopy(db: DatabaseSync, file: string, from: number): number {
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
    return version;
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
): MigrationCopy {
  const at = new Date();
  const folder = backupFolder('migration', `v${from}-v${to}-${process.pid}`, at, env);
  const file = join(folder, COPY);
  try {
    mkdir(folder, { recursive: true });
    db.prepare('VACUUM INTO ?').run(file);
    const isBefore = checkCopy(db, file, from) === from;
    const { size, mtimeMs } = lstat(file);
    const made = { at: at.toISOString(), from, to, size, mtimeMs };
    return { folder, mark: { madeBy: 'rucher', operation: 'migration', ...made }, isBefore };
  } catch (error) {
    if (exists(folder)) removeFile(file);
    throw new RucherError(
      'CARNET_REFUSED',
      `The Carnet database ${path} was not migrated from v${from} to v${to}: its copy to ${file} failed (${(error as Error).message}).`,
      'Free some space or fix that folder, then run rucher again.',
    );
  }
}

function warn(what: string, error: unknown): void {
  process.stderr.write(`rucher: ${what}: ${(error as Error).message}\n`);
}

// The mark of a folder holding one of our copies, unchanged, and nothing else; links not followed.
function ourMark(folder: string): Mark | undefined {
  const entries = readdirEntries(folder);
  const names = entries.map((entry) => entry.name).sort();
  if (names.join('/') !== [COPY, MARKER].join('/')) return undefined;
  if (!entries.every((entry) => entry.isFile())) return undefined;
  const mark = JSON.parse(readFile(join(folder, MARKER))) as Partial<Mark>;
  if (mark.madeBy !== 'rucher' || mark.operation !== 'migration') return undefined;
  if (typeof mark.at !== 'string' || typeof mark.done !== 'string') return undefined;
  const { size, mtimeMs } = lstat(join(folder, COPY));
  return mark.size === size && mark.mtimeMs === mtimeMs ? (mark as Mark) : undefined;
}

interface Migration {
  to: number;
  at: string;
  done: string;
  folders: string[];
}

// Processes migrating at once each copy before one of them migrates and are done after it, so
// their spans overlap. One starting between two steps copies from a later version.
function migrations(copies: { folder: string; mark: Mark }[]): Migration[] {
  const found: Migration[] = [];
  for (const { folder, mark } of copies.sort((a, b) => a.mark.at.localeCompare(b.mark.at))) {
    const { to, at, done } = mark;
    const same = found.find((m) => m.to === to && at <= m.done);
    if (!same) {
      found.push({ to, at, done, folders: [folder] });
      continue;
    }
    same.folders.push(folder);
    same.at = at;
    if (done > same.done) same.done = done;
  }
  return found;
}

function removeOldCopies(made: string, env: NodeJS.ProcessEnv): void {
  const root = backupsDirectory(env);
  const copies: { folder: string; mark: Mark }[] = [];
  for (const entry of readdirEntries(root)) {
    if (!entry.isDirectory() || !COPY_FOLDER.test(entry.name)) continue;
    const folder = join(root, entry.name);
    try {
      const mark = ourMark(folder);
      if (mark) copies.push({ folder, mark });
    } catch (error) {
      warn(`kept the copy ${folder}, which could not be read`, error);
    }
  }
  const newestFirst = migrations(copies).sort((a, b) => b.at.localeCompare(a.at));
  for (const { folders } of newestFirst.slice(KEPT_MIGRATIONS)) {
    if (folders.includes(made)) continue;
    for (const folder of folders) {
      try {
        // File by file: whatever appeared since the check stays, with its folder.
        removeFile(join(folder, COPY));
        removeFile(join(folder, MARKER));
        removeEmptyFolder(folder);
      } catch (error) {
        warn(`could not delete the old copy ${folder}`, error);
      }
    }
  }
}

// Marked only once the migration succeeded: the copy of a failed one is never deleted.
function afterMigration(copy: MigrationCopy, env: NodeJS.ProcessEnv): void {
  try {
    if (copy.isBefore) {
      const mark: Mark = { ...copy.mark, done: new Date().toISOString() };
      writeFile(join(copy.folder, MARKER), `${JSON.stringify(mark)}\n`);
    }
    removeOldCopies(copy.folder, env);
  } catch (error) {
    warn('old migration copies were not cleaned up', error);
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
  let copy: MigrationCopy | undefined;
  const db = openDatabase(path, {
    beforeMigration: (db, from, to) => {
      if (!published && isReal(path)) refuseUnpublished(path, from, to, env);
      if (from === 0) return;
      refuseUnderOlderServer(to, env);
      copy = copyBefore(db, path, from, to, env);
    },
  });
  if (copy) afterMigration(copy, env);
  return db;
}
