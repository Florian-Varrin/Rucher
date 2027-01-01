import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vite-plus/test';
import { processStart } from '../../system/src/process.ts';

const SCRIPT = fileURLToPath(new URL('../dev/clone-home.ts', import.meta.url));

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// Made-up real data: its own XDG folders, and a place for the copy.
function machine() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rucher-clone-')));
  roots.push(root);
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: root,
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'share'),
  };
  const data = join(root, 'share', 'rucher');
  const run = join(data, 'workspaces', 'shop');
  mkdirSync(join(root, 'config', 'rucher'), { recursive: true });
  mkdirSync(join(run, 'worktrees', 'audit'), { recursive: true });
  mkdirSync(join(run, 'reports'));
  writeFileSync(join(run, 'reports', 'audit-1.md'), 'first\n');
  const db = new DatabaseSync(join(data, 'carnet.db'));
  db.exec('CREATE TABLE sessions (id TEXT)');
  db.close();
  return { root, env, run, home: join(root, 'try') };
}

function clone(env: NodeJS.ProcessEnv, args: string[], input = '') {
  return spawnSync(process.execPath, [SCRIPT, ...args], { env, input, encoding: 'utf8' });
}

const report = (home: string) =>
  readFileSync(join(home, 'data', 'workspaces', 'shop', 'reports', 'audit-1.md'), 'utf8');

test('a copy records when it was made and leaves the worktrees behind', () => {
  const { env, home } = machine();
  const config = join(env.XDG_CONFIG_HOME!, 'rucher');
  writeFileSync(join(config, 'config.json'), '{}\n');
  writeFileSync(
    join(config, 'keys.json'),
    `${JSON.stringify({ typesafe: 'secret-value-not-real' })}\n`,
  );
  expect(clone(env, [home]).status).toBe(0);
  expect(existsSync(join(home, 'config', 'keys.json'))).toBe(false);
  expect(existsSync(join(home, 'config', 'config.json'))).toBe(true);
  const marker = JSON.parse(readFileSync(join(home, 'copy.json'), 'utf8')) as { copiedAt: string };
  expect(Date.now() - Date.parse(marker.copiedAt)).toBeLessThan(60_000);
  expect(existsSync(join(home, 'data', 'workspaces', 'shop', 'worktrees'))).toBe(false);
  expect(clone(env, [home]).status).toBe(1);
});

test('a refresh asks first, then replaces the copy whole', () => {
  const { root, env, run, home } = machine();
  clone(env, [home]);
  writeFileSync(join(home, 'made-in-the-copy'), '');
  writeFileSync(join(run, 'reports', 'audit-1.md'), 'second\n');

  for (const answer of ['', 'n\n']) {
    expect(clone(env, ['--refresh', home], answer).status).toBe(1);
    expect(report(home)).toBe('first\n');
  }
  const done = clone(env, ['--refresh', home], 'y\n');
  expect(done.status).toBe(0);
  expect(report(home)).toBe('second\n');
  expect(existsSync(join(home, 'made-in-the-copy'))).toBe(false);
  expect(readdirSync(root).filter((name) => name.startsWith('try'))).toEqual(['try']);
});

test.skipIf(process.getuid?.() === 0)('a refresh that fails halfway leaves the copy', () => {
  const { root, env, run, home } = machine();
  clone(env, [home]);
  writeFileSync(join(run, 'reports', 'audit-1.md'), 'second\n');
  const unreadable = join(run, 'unreadable');
  writeFileSync(unreadable, '');
  chmodSync(unreadable, 0);

  const failed = clone(env, ['--refresh', home], 'y\n');
  expect(failed.status).toBe(1);
  expect(failed.stderr).toContain('is as it was');
  expect(report(home)).toBe('first\n');
  expect(existsSync(join(home, 'data', 'carnet.db'))).toBe(true);
  expect(readdirSync(root).filter((name) => name.startsWith('try'))).toEqual(['try']);
});

test('a refresh refuses a folder a server uses, or one that is no copy', async () => {
  const { root, env, home } = machine();
  clone(env, [home]);
  writeFileSync(join(home, 'kept'), '');
  mkdirSync(join(home, 'run'));
  const lock = (pidStart: string | null) =>
    writeFileSync(join(home, 'run', 'server.lock'), JSON.stringify({ pid: process.pid, pidStart }));
  lock(processStart(process.pid));
  expect(clone(env, ['--refresh', home], 'y\n').stderr).toContain('A server is using');

  rmSync(join(home, 'run', 'server.lock'));
  const server = createServer();
  await new Promise<void>((done) => server.listen(join(home, 'run', 'server.sock'), done));
  // The child blocks this process, which the kernel still accepts for.
  expect(clone(env, ['--refresh', home], 'y\n').stderr).toContain('A server is using');
  server.close();
  expect(existsSync(join(home, 'kept'))).toBe(true);

  // A lock left by a dead server, whose pid another process took.
  lock('another start');
  expect(clone(env, ['--refresh', home], 'n\n').stderr).toContain('Nothing changed');

  expect(clone(env, ['--refresh', root], 'y\n').stderr).toContain('holds the real data');
  const other = join(root, 'other');
  mkdirSync(other);
  expect(clone(env, ['--refresh', other], 'y\n').stderr).toContain('is not a copy');
});

test('a copy holds no link back to what it was copied from', () => {
  const { root, env, run, home } = machine();
  const dotfiles = join(root, 'dotfiles');
  const config = join(root, 'config', 'rucher');
  renameSync(config, dotfiles);
  symlinkSync(dotfiles, config);
  writeFileSync(join(dotfiles, 'real.json'), 'real\n');
  symlinkSync(join(dotfiles, 'real.json'), join(dotfiles, 'config.json'));
  const moved = join(root, 'moved-run');
  renameSync(run, moved);
  symlinkSync(moved, run);
  const elsewhere = join(root, 'elsewhere');
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, join(moved, 'linked'));
  symlinkSync(join(moved, 'reports', 'audit-1.md'), join(moved, 'latest.md'));

  const done = clone(env, [home]);

  expect(done.status).toBe(0);
  expect(done.stderr).toContain('Left out, a link to a folder outside the data');
  writeFileSync(join(home, 'config', 'config.json'), 'copy\n');
  const copied = join(home, 'data', 'workspaces', 'shop');
  writeFileSync(join(copied, 'latest.md'), 'copy\n');
  writeFileSync(join(copied, 'reports', 'audit-1.md'), 'copy\n');
  expect(readFileSync(join(dotfiles, 'real.json'), 'utf8')).toBe('real\n');
  expect(readFileSync(join(moved, 'reports', 'audit-1.md'), 'utf8')).toBe('first\n');
  expect(existsSync(join(copied, 'linked'))).toBe(false);
  expect(existsSync(join(copied, 'worktrees'))).toBe(false);
});

test.skipIf(process.getuid?.() === 0)('an old copy that cannot be deleted is told', () => {
  const { root, env, home } = machine();
  clone(env, [home]);
  const locked = join(home, 'locked');
  mkdirSync(locked);
  writeFileSync(join(locked, 'file'), '');
  chmodSync(locked, 0o500);

  const done = clone(env, ['--refresh', home], 'y\n');

  const old = readdirSync(root).find((name) => name.endsWith('.old'))!;
  chmodSync(join(root, old, 'locked'), 0o700);
  expect(done.status).toBe(0);
  expect(done.stderr).toContain(`remove ${join(root, old)}`);
  expect(existsSync(join(home, 'copy.json'))).toBe(true);
});

function filesIn(folder: string): number {
  return readdirSync(folder, { withFileTypes: true }).reduce((count, entry) => {
    if (entry.isDirectory()) return count + filesIn(join(folder, entry.name));
    return count + (entry.isFile() ? 1 : 0);
  }, 0);
}

test('packages that link to each other are copied once, their links kept in the copy', () => {
  const { env, run, home } = machine();
  const sandbox = join(run, 'sandboxes', 'spike');
  const names = Array.from({ length: 6 }, (_, at) => `package-${at}`);
  for (const [at, name] of names.entries()) {
    const folder = join(sandbox, name);
    mkdirSync(join(folder, 'node_modules'), { recursive: true });
    writeFileSync(join(folder, 'index.js'), 'first\n');
    for (const other of names.slice(0, at)) {
      symlinkSync(join('..', '..', other), join(folder, 'node_modules', other));
    }
  }
  symlinkSync(join(sandbox, 'package-0'), join(run, 'absolute'));

  expect(clone(env, [home]).status).toBe(0);

  const copied = join(home, 'data', 'workspaces', 'shop');
  expect(filesIn(copied)).toBe(filesIn(run));
  for (const path of ['absolute', 'sandboxes/spike/package-5/node_modules/package-0']) {
    expect(realpathSync(join(copied, path))).toBe(join(copied, 'sandboxes/spike/package-0'));
  }
});

test('no link brings a worktree into the copy', () => {
  const { env, run, home } = machine();
  const worktree = join(run, 'worktrees', 'audit');
  writeFileSync(join(worktree, 'code.js'), '');
  symlinkSync(worktree, join(run, 'current'));
  symlinkSync(join(worktree, 'code.js'), join(run, 'reports', 'code.js'));

  const done = clone(env, [home]);

  expect(done.status).toBe(0);
  expect(done.stderr).toContain('Left out, a link into the worktrees');
  const copied = join(home, 'data', 'workspaces', 'shop');
  expect(readdirSync(copied).sort()).toEqual(['reports']);
  expect(readdirSync(join(copied, 'reports'))).toEqual(['audit-1.md']);
});
