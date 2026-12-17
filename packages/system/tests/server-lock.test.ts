import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from 'vite-plus/test';
import { processStart, runningServer, serverLockPath, takeServerLock } from '../src/index.ts';

const execFileAsync = promisify(execFile);

function home(): NodeJS.ProcessEnv {
  return { RUCHER_HOME: mkdtempSync(join(tmpdir(), 'lock-')) };
}

test('one process holds the server lock; a dead holder is taken over', () => {
  const env = home();
  const first = takeServerLock(env);
  expect('release' in first).toBe(true);
  expect(runningServer(env)).toEqual({ pid: process.pid, pidStart: processStart(process.pid) });
  expect(takeServerLock(env)).toEqual({ heldBy: runningServer(env) });
  if ('release' in first) first.release();
  expect(runningServer(env)).toBeUndefined();

  const dead = spawnSync(process.execPath, ['-e', '0']).pid!;
  writeFileSync(serverLockPath(env), JSON.stringify({ pid: dead, pidStart: 'gone' }));
  expect(runningServer(env)).toBeUndefined();
  const again = takeServerLock(env);
  expect('release' in again).toBe(true);
  if ('release' in again) again.release();
});

test('a recycled pid in the lock does not pass for the server', () => {
  const env = home();
  takeServerLock(env);
  writeFileSync(serverLockPath(env), JSON.stringify({ pid: process.pid, pidStart: 'other' }));
  expect(runningServer(env)).toBeUndefined();
});

test('takers racing for a stale lock: exactly one wins', async () => {
  const env = home();
  const dead = spawnSync(process.execPath, ['-e', '0']).pid!;
  mkdirSync(dirname(serverLockPath(env)), { recursive: true });
  writeFileSync(serverLockPath(env), JSON.stringify({ pid: dead, pidStart: 'gone' }));
  const source = pathToFileURL(join(import.meta.dirname, '..', 'src', 'index.ts')).href;
  const script = `
    const { takeServerLock } = await import(${JSON.stringify(source)});
    const attempt = takeServerLock(process.env);
    process.stdout.write('release' in attempt ? 'won' : 'lost');
    setTimeout(() => {}, 1000);
  `;
  const takers = Array.from({ length: 6 }, () =>
    execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, ...env },
    }),
  );
  const results = (await Promise.all(takers)).map((result) => result.stdout);
  expect(results.filter((result) => result === 'won')).toHaveLength(1);
  expect(results.filter((result) => result === 'lost')).toHaveLength(5);
});
