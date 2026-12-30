import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { userInfo } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { migrations, openDatabase, refuseOutsideTests, schemaVersion } from '@rucher/carnet';
import { backupsDirectory, databasePath, realDatabasePaths } from '@rucher/system';
import { openCarnetFile, publishedBuild } from '../src/carnet-file.ts';
import { openCarnet, openCarnetStore, openWorkspaceCarnet } from '../src/index.ts';
import { tempDirectory, testHome } from './helpers.ts';

const LATEST = migrations.length;
const FIXTURE = readFileSync(new URL('fixtures/v19.sql', import.meta.url), 'utf8');
const refused = expect.objectContaining({ code: 'CARNET_REFUSED' });

afterEach(() => vi.unstubAllEnvs());

function thrown(run: () => unknown): { code?: string; message: string; hint?: string } {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error('nothing was thrown');
}

function versionOf(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return schemaVersion(db);
  } finally {
    db.close();
  }
}

function oldDatabase(path: string): string {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(FIXTURE);
  db.close();
  return path;
}

// The user's own locations, played by temporary folders.
function realHome(): { env: NodeJS.ProcessEnv; path: string } {
  const home = tempDirectory('real-');
  vi.stubEnv('HOME', home);
  for (const name of ['RUCHER_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CONFIG_HOME']) {
    vi.stubEnv(name, undefined);
  }
  return { env: { HOME: home }, path: join(home, '.local', 'share', 'rucher', 'carnet.db') };
}

test('an env given in place of the options is a type error, and refused at run time', () => {
  const env: NodeJS.ProcessEnv = testHome();
  // @ts-expect-error The options hold the env.
  expect(() => openCarnetStore(env)).toThrow(refused);
  // @ts-expect-error The env is required.
  expect(() => openCarnetStore({})).toThrow(refused);
  // @ts-expect-error The options are required.
  expect(() => openCarnetStore()).toThrow(refused);
  // @ts-expect-error The options hold the env.
  expect(() => openCarnet(env)).toThrow(refused);
  // @ts-expect-error The options hold the env.
  expect(() => openWorkspaceCarnet(null, env)).toThrow(refused);
  expect(existsSync(databasePath(env))).toBe(false);
});

// A folder nobody can make, never the account's own: a broken guard must not reach it from here.
test('a test without a test folder opens nothing', () => {
  const home = '/nonexistent-rucher-home';
  const path = join(home, '.local', 'share', 'rucher', 'carnet.db');
  expect(thrown(() => openCarnetStore({ env: { HOME: home } }))).toMatchObject({
    code: 'CARNET_REFUSED',
    message: expect.stringContaining(path),
    hint: expect.stringContaining('RUCHER_HOME'),
  });
  expect(() => openDatabase(path)).toThrow(refused);
  expect(() => openDatabase(path, { beforeMigration: () => {} })).toThrow(refused);

  const root = process.env.CARNET_TEST_ROOT!.split(delimiter)[0]!;
  const outside = join(root, '..', 'elsewhere', 'carnet.db');
  expect(() => openDatabase(outside)).toThrow(refused);
  expect(existsSync(dirname(outside))).toBe(false);
});

test("the account's own database is known whatever HOME and RUCHER_HOME say", () => {
  const own = join(userInfo().homedir, '.local', 'share', 'rucher', 'carnet.db');
  const { path } = realHome();
  vi.stubEnv('RUCHER_HOME', '/elsewhere');
  expect(realDatabasePaths()).toEqual([path, own]);
});

test('a run without the shared setup opens no file', () => {
  const path = join(tempDirectory(), 'carnet.db');
  expect(() => refuseOutsideTests(path, { VITEST: 'true' })).toThrow(refused);
  expect(() => refuseOutsideTests(path)).not.toThrow();
  expect(() => refuseOutsideTests(path, {})).not.toThrow();
});

test('an unpublished build refuses to migrate the real Carnet, or to create it', () => {
  expect(publishedBuild()).toBe(false);
  const { env, path } = realHome();
  const created = thrown(() => openCarnetStore({ env }));
  expect(created).toMatchObject({ code: 'CARNET_REFUSED' });

  rmSync(path, { force: true });
  oldDatabase(path);
  const error = thrown(() => openCarnetStore({ env }));
  expect(error).toMatchObject({ code: 'CARNET_REFUSED' });
  expect(error.message).toContain(path);
  expect(error.hint).toContain('RUCHER_HOME=');
  expect(versionOf(path)).toBe(19);

  // The same file under another name is still the real one.
  const link = join(tempDirectory('link-'), 'rucher');
  symlinkSync(dirname(path), link);
  expect(() => openCarnetFile(join(link, 'carnet.db'), env)).toThrow(refused);
  expect(() => openCarnetFile(path, { ...env, RUCHER_MIGRATE_REAL: '1' })).toThrow(refused);
  expect(versionOf(path)).toBe(19);
});

test('naming the version allows that one migration, copied first', () => {
  const { env, path } = realHome();
  oldDatabase(path);
  openCarnetStore({ env: { ...env, RUCHER_MIGRATE_REAL: String(LATEST) } }).close();
  expect(versionOf(path)).toBe(LATEST);
  const [folder] = readdirSync(backupsDirectory(env));
  expect(versionOf(join(backupsDirectory(env), folder!, 'carnet.db'))).toBe(19);
});

test('a published build copies the real Carnet, then migrates it', () => {
  const { env, path } = realHome();
  oldDatabase(path);
  openCarnetFile(path, env, true).close();
  expect(versionOf(path)).toBe(LATEST);
  const folders = readdirSync(backupsDirectory(env));
  expect(folders).toHaveLength(1);
  expect(folders[0]).toContain(`-migration-v19-v${LATEST}-`);
  const copy = join(backupsDirectory(env), folders[0]!, 'carnet.db');
  expect(versionOf(copy)).toBe(19);

  openCarnetFile(path, env, true).close();
  expect(readdirSync(backupsDirectory(env))).toHaveLength(1);
});

test('without a copy, nothing is migrated', () => {
  const { env, path } = realHome();
  oldDatabase(path);
  mkdirSync(dirname(backupsDirectory(env)), { recursive: true });
  writeFileSync(backupsDirectory(env), 'a file where the folder goes');
  const error = thrown(() => openCarnetFile(path, env, true));
  expect(error).toMatchObject({ code: 'CARNET_REFUSED' });
  expect(error.message).toContain(path);
  expect(versionOf(path)).toBe(19);
});

test('a new database needs no copy, and a test home no permission', () => {
  const env = testHome();
  openCarnetStore({ env }).close();
  expect(existsSync(backupsDirectory(env))).toBe(false);

  const old = testHome();
  oldDatabase(databasePath(old));
  openCarnetStore({ env: old }).close();
  expect(versionOf(databasePath(old))).toBe(LATEST);
  expect(readdirSync(backupsDirectory(old))).toHaveLength(1);
});

test('a database opened below core is not migrated unguarded', () => {
  const path = oldDatabase(join(tempDirectory(), 'carnet.db'));
  expect(() => openDatabase(path)).toThrow(refused);
  expect(versionOf(path)).toBe(19);
});
