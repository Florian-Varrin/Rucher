import {
  chmodSync,
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { backupsDirectory, databasePath } from '@rucher/system';
import { openCarnetFile } from '../src/carnet-file.ts';
import { tempDirectory, testHome } from './helpers.ts';

const FIXTURE = readFileSync(new URL('fixtures/v19.sql', import.meta.url), 'utf8');
const MARKER = 'made-for-migration.json';

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function oldDatabase(path: string, extra = ''): void {
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${path}${suffix}`, { force: true });
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(FIXTURE);
  db.exec(extra);
  db.close();
}

// Migrates an old database on the given day, and returns the folder of the copy it made.
function migrate(env: NodeJS.ProcessEnv, day: number, extra = ''): string {
  vi.setSystemTime(new Date(Date.UTC(2026, 0, day)));
  const path = databasePath(env);
  oldDatabase(path, extra);
  openCarnetFile(path, env, true).close();
  return folderOf(env, day);
}

function folderOf(env: NodeJS.ProcessEnv, day: number): string {
  const stamp = `202601${String(day).padStart(2, '0')}T`;
  return readdirSync(backupsDirectory(env)).find((name) => name.startsWith(stamp))!;
}

// A copy of a marked folder, its mark matching the new file.
function clone(source: string, folder: string, mark: object = {}): void {
  cpSync(source, folder, { recursive: true });
  const { size, mtimeMs } = statSync(join(folder, 'carnet.db'));
  const made = JSON.parse(readFileSync(join(source, MARKER), 'utf8')) as object;
  writeFileSync(join(folder, MARKER), JSON.stringify({ ...made, size, mtimeMs, ...mark }));
}

function seven(env: NodeJS.ProcessEnv): string[] {
  return [1, 2, 3, 4, 5, 6, 7].map((day) => migrate(env, day));
}

function contents(env: NodeJS.ProcessEnv): string[] {
  return (readdirSync(backupsDirectory(env), { recursive: true }) as string[]).sort();
}

test('a copy holds the database and the mark, and the 5 newest migrations are kept', () => {
  const env = testHome();
  const made = seven(env);
  expect(readdirSync(backupsDirectory(env)).sort()).toEqual(made.slice(2));
  const newest = join(backupsDirectory(env), made[6]!);
  expect(readdirSync(newest).sort()).toEqual(['carnet.db', MARKER]);
  expect(JSON.parse(readFileSync(join(newest, MARKER), 'utf8'))).toMatchObject({
    madeBy: 'rucher',
    operation: 'migration',
    from: 19,
  });
});

test('nothing but our own untouched copies is deleted', () => {
  const env = testHome();
  const root = backupsDirectory(env);
  const model = join(root, migrate(env, 1));
  // Older than any of ours, each one a copy of a real one with one difference.
  const lookalike = (name: string, change: (folder: string) => void) => {
    const folder = join(root, `20250101T000000Z-${name}`);
    clone(model, folder);
    change(folder);
  };
  const elsewhere = tempDirectory('elsewhere-');
  cpSync(model, join(elsewhere, 'copy'), { recursive: true });

  lookalike('by-hand', (folder) => rmSync(join(folder, MARKER)));
  lookalike('merge-old', (folder) => {
    rmSync(join(folder, MARKER));
    writeFileSync(join(folder, 'plan.json'), '{}');
  });
  lookalike('migration-v1-v2-1', (folder) => writeFileSync(join(folder, 'note.txt'), 'mine'));
  lookalike('migration-v1-v2-2', (folder) => mkdirSync(join(folder, 'more')));
  lookalike('migration-v1-v2-3', (folder) => writeFileSync(join(folder, 'carnet.db-wal'), ''));
  lookalike('migration-v1-v2-4', (folder) => rmSync(join(folder, 'carnet.db')));
  lookalike('migration-v1-v2-5', (folder) => writeFileSync(join(folder, MARKER), '{}'));
  lookalike('migration-v1-v2-6', (folder) => writeFileSync(join(folder, MARKER), 'not json'));
  lookalike('migration-v1-v2-7', (folder) => {
    rmSync(join(folder, 'carnet.db'));
    symlinkSync(join(elsewhere, 'copy', 'carnet.db'), join(folder, 'carnet.db'));
  });
  lookalike('migration-v1-v2-8', (folder) => {
    rmSync(join(folder, MARKER));
    symlinkSync(join(elsewhere, 'copy', MARKER), join(folder, MARKER));
  });
  lookalike('keep-this-one', () => {});
  lookalike('migration-v1-v2-11', (folder) => {
    const db = new DatabaseSync(join(folder, 'carnet.db'));
    db.exec('CREATE TABLE mine (x)');
    db.close();
  });
  lookalike('migration-v1-v2-12', (folder) =>
    utimesSync(join(folder, 'carnet.db'), new Date(0), new Date(0)),
  );
  symlinkSync(join(elsewhere, 'copy'), join(root, '20250101T000000Z-migration-v1-v2-9'));
  writeFileSync(join(root, 'loose.db'), 'mine');
  writeFileSync(join(root, '20250101T000000Z-migration-v1-v2-10'), 'a file');
  const others = readdirSync(root).filter((name) => name.startsWith('2025') || name === 'loose.db');
  const before = contents(env).filter((path) => others.includes(path.split('/')[0]!));
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);

  const ours = [2, 3, 4, 5, 6, 7].map((day) => migrate(env, day));

  expect(readdirSync(root).sort()).toEqual([...others, ...ours.slice(1)].sort());
  expect(contents(env).filter((path) => others.includes(path.split('/')[0]!))).toEqual(before);
  expect(readdirSync(join(elsewhere, 'copy')).sort()).toEqual(['carnet.db', MARKER]);
});

test('a failed migration deletes nothing, and its copy is never deleted', () => {
  const env = testHome();
  const made = seven(env);
  // Six migrations, one more than are kept.
  const at = '2026-01-01T00:00:00.000Z';
  clone(join(backupsDirectory(env), made[6]!), join(backupsDirectory(env), made[0]!), {
    at,
    done: at,
  });
  const before = contents(env);

  // A table that a later migration creates.
  expect(() => migrate(env, 8, 'CREATE TABLE jobs (x)')).toThrow(/jobs/);
  const failed = folderOf(env, 8);
  expect(readdirSync(join(backupsDirectory(env), failed))).toEqual(['carnet.db']);
  expect(contents(env)).toEqual([...before, failed, join(failed, 'carnet.db')].sort());

  for (const day of [9, 10, 11, 12, 13, 14]) migrate(env, day);
  expect(readdirSync(backupsDirectory(env))).toContain(failed);
  expect(readdirSync(backupsDirectory(env))).toHaveLength(6);
});

test('the copies of processes migrating at once count as one migration', () => {
  const env = testHome();
  const root = backupsDirectory(env);
  const earlier = [1, 2, 3, 4].map((day) => migrate(env, day));
  const first = migrate(env, 5);
  // Seven more processes: each copied before the first was done, however long that took.
  const others = [1, 2, 3, 4, 5, 6, 7].map((n) => {
    const name = first.replace(/\d+$/, `${n}`);
    clone(join(root, first), join(root, name), {
      at: `2026-01-05T0${n}:00:00.000Z`,
      done: `2026-01-05T0${n + 1}:30:00.000Z`,
    });
    return name;
  });
  const marked = JSON.parse(readFileSync(join(root, first, MARKER), 'utf8')) as object;
  writeFileSync(
    join(root, first, MARKER),
    JSON.stringify({ ...marked, done: '2026-01-05T01:00:00.000Z' }),
  );

  const next = migrate(env, 6);
  expect(readdirSync(root).sort()).toEqual([...earlier.slice(1), first, ...others, next].sort());

  const last = [7, 8, 9, 10].map((day) => migrate(env, day));
  expect(readdirSync(root).sort()).toEqual([next, ...last].sort());
});

test('copies from a version reached part way count in the same migration', () => {
  const env = testHome();
  const root = backupsDirectory(env);
  const earlier = [1, 2, 3, 4].map((day) => migrate(env, day));
  const first = migrate(env, 5);
  const whole = JSON.parse(readFileSync(join(root, first, MARKER), 'utf8')) as object;
  writeFileSync(
    join(root, first, MARKER),
    JSON.stringify({ ...whole, done: '2026-01-05T02:00:00.000Z' }),
  );
  const late = first.replace(/v19-/, 'v30-');
  clone(join(root, first), join(root, late), {
    from: 30,
    at: '2026-01-05T01:00:00.000Z',
    done: '2026-01-05T03:00:00.000Z',
  });

  const next = migrate(env, 6);
  expect(readdirSync(root).sort()).toEqual([...earlier.slice(1), first, late, next].sort());
});

test('the copy just made is kept, however old its date', () => {
  const env = testHome();
  const made = [10, 11, 12, 13, 14].map((day) => migrate(env, day));
  const late = migrate(env, 1);
  expect(readdirSync(backupsDirectory(env)).sort()).toEqual([late, ...made].sort());
});

// Root deletes from a read-only folder.
test.skipIf(process.getuid?.() === 0 || process.platform === 'win32')(
  'a copy that cannot be deleted is logged, and the database still opens',
  () => {
    const env = testHome();
    const made = [1, 2, 3, 4, 5].map((day) => migrate(env, day));
    const stuck = join(backupsDirectory(env), made[0]!);
    chmodSync(stuck, 0o500);
    const logged = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      migrate(env, 6);
    } finally {
      chmodSync(stuck, 0o700);
    }
    expect(logged).toHaveBeenCalledWith(expect.stringContaining(stuck));
    expect(readdirSync(stuck).sort()).toEqual(['carnet.db', MARKER]);
  },
);
