import { RucherError } from '@rucher/protocol';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vite-plus/test';
import { migrate, migrations, openDatabase, schemaVersion } from '../src/index.ts';

const OPEN = fileURLToPath(new URL('../src/db/open.ts', import.meta.url));

function databasePath(): string {
  return join(mkdtempSync(join(tmpdir(), 'rucher-migrate-')), 'carnet.db');
}

function columns(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
    (column) => column.name,
  );
}

function openInChild(path: string): Promise<{ code: number | null; stderr: string }> {
  const script = `const { openDatabase } = await import(${JSON.stringify(OPEN)}); openDatabase(${JSON.stringify(path)}, { beforeMigration: () => {} }).close();`;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [
      '--experimental-transform-types',
      '--no-warnings',
      '--input-type=module',
      '-e',
      script,
    ]);
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('close', (code) => resolve({ code, stderr }));
  });
}

test('an up-to-date database opens without taking the write lock', () => {
  const path = databasePath();
  openDatabase(path).close();
  const holder = new DatabaseSync(path);
  holder.exec('BEGIN IMMEDIATE');
  const db = openDatabase(path);
  expect(schemaVersion(db)).toBe(migrations.length);
  db.close();
  holder.exec('ROLLBACK');
  holder.close();
});

test('processes migrating the same database at once apply each step once', async () => {
  const path = databasePath();
  const results = await Promise.all([openInChild(path), openInChild(path), openInChild(path)]);
  for (const result of results) expect(result).toEqual({ code: 0, stderr: '' });
  const db = new DatabaseSync(path);
  expect(schemaVersion(db)).toBe(migrations.length);
  expect(columns(db, 'agents')).toContain('status_since');
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  db.close();
});

test('a connection opened before another one migrated finds nothing left to run', () => {
  const path = databasePath();
  const early = new DatabaseSync(path);
  const db = openDatabase(path);
  migrate(early);
  expect(schemaVersion(early)).toBe(migrations.length);
  expect(columns(early, 'agents')).toEqual(columns(db, 'agents'));
  early.close();
  db.close();
});

test('a database newer than the code is refused with both versions named', () => {
  const path = databasePath();
  const newer = new DatabaseSync(path);
  newer.exec(`PRAGMA user_version = ${migrations.length + 1}`);
  newer.close();
  let caught: unknown;
  try {
    openDatabase(path);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(RucherError);
  expect((caught as RucherError).code).toBe('SCHEMA_TOO_NEW');
  expect((caught as RucherError).message).toContain(
    `schema v${migrations.length + 1}, newer than this rucher (v${migrations.length})`,
  );
});
