import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';
import { schemaVersion } from '@rucher/carnet';
import {
  backupsDirectory,
  databasePath,
  processStart,
  serverLockPath,
  takeServerLock,
} from '@rucher/system';
import { CARNET_SCHEMA_VERSION, openCarnetFile } from '../src/carnet-file.ts';
import { testHome } from './helpers.ts';

const FIXTURE = readFileSync(new URL('fixtures/v19.sql', import.meta.url), 'utf8');

let other: ChildProcess;
let live: { pid: number; pidStart: string };

beforeAll(() => {
  other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  live = { pid: other.pid!, pidStart: processStart(other.pid!)! };
});
afterAll(() => {
  other.kill();
});

function oldHome(): NodeJS.ProcessEnv {
  const env = testHome();
  mkdirSync(dirname(databasePath(env)), { recursive: true });
  const db = new DatabaseSync(databasePath(env));
  db.exec(FIXTURE);
  db.close();
  return env;
}

function lock(env: NodeJS.ProcessEnv, holder: object): void {
  mkdirSync(dirname(serverLockPath(env)), { recursive: true });
  writeFileSync(serverLockPath(env), JSON.stringify(holder));
}

function versionOf(env: NodeJS.ProcessEnv): number {
  const db = new DatabaseSync(databasePath(env), { readOnly: true });
  try {
    return schemaVersion(db);
  } finally {
    db.close();
  }
}

function migrates(env: NodeJS.ProcessEnv): void {
  openCarnetFile(databasePath(env), env, true).close();
  expect(versionOf(env)).toBe(CARNET_SCHEMA_VERSION);
}

test.each([
  ['that says no schema', {}],
  ['built for an older schema', { schema: CARNET_SCHEMA_VERSION - 1 }],
])('a running server %s keeps the database from being migrated', (_, built) => {
  const env = oldHome();
  lock(env, { ...live, ...built });

  expect(() => openCarnetFile(databasePath(env), env, true)).toThrow(
    expect.objectContaining({
      code: 'CARNET_REFUSED',
      message: expect.stringMatching(
        new RegExp(`pid ${live.pid}.*rucher server stop --force.*rucher server status`),
      ),
    }),
  );
  expect(versionOf(env)).toBe(19);
  expect(existsSync(backupsDirectory(env))).toBe(false);
});

test.each([
  ['of an update', () => ({ ...live, updating: true })],
  ['of a server as recent', () => ({ ...live, schema: CARNET_SCHEMA_VERSION })],
  ['of a dead process', () => ({ pid: 2 ** 30, pidStart: 'gone' })],
  ['whose pid another process took', () => ({ pid: live.pid, pidStart: 'gone' })],
  ['that cannot be read', () => ({ pid: 'none' })],
])('a lock %s lets the database be migrated', (_, holder) => {
  const env = oldHome();
  lock(env, holder());
  migrates(env);
});

test('the process holding the lock migrates, and so does one with no lock', () => {
  const env = oldHome();
  const held = takeServerLock(env);
  migrates(env);
  if ('release' in held) held.release();
  migrates(oldHome());
});

test('a database already migrated opens whatever the lock', () => {
  const env = oldHome();
  migrates(env);
  lock(env, live);
  migrates(env);
});
