import { randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { rucherPaths } from './paths.ts';
import { processMatches, processStart } from './process.ts';
import { SystemError } from './system-error.ts';

export interface ServerLock {
  pid: number;
  pidStart: string;
  // Held by an update, so that no server starts while the files are replaced.
  updating?: boolean;
  // The Carnet schema the holder was built for.
  schema?: number;
}

export function serverLockPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(rucherPaths(env).run, 'server.lock');
}

export function serverLogPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(rucherPaths(env).state, 'server.log');
}

function readLock(path: string): ServerLock | undefined {
  try {
    const lock = JSON.parse(readFileSync(path, 'utf8')) as Partial<ServerLock>;
    return Number.isInteger(lock.pid) && typeof lock.pidStart === 'string'
      ? {
          pid: lock.pid!,
          pidStart: lock.pidStart,
          ...(lock.updating ? { updating: true } : {}),
          ...(Number.isInteger(lock.schema) ? { schema: lock.schema! } : {}),
        }
      : undefined;
  } catch {
    return undefined;
  }
}

/** The server holding the lock, if it still runs: same pid, same start. */
export function runningServer(env: NodeJS.ProcessEnv = process.env): ServerLock | undefined {
  const lock = readLock(serverLockPath(env));
  return lock && processMatches(lock.pid, lock.pidStart) ? lock : undefined;
}

export type LockAttempt = { release: () => void } | { heldBy: ServerLock };

function alive(lock: ServerLock | undefined): lock is ServerLock {
  return lock !== undefined && processMatches(lock.pid, lock.pidStart);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

// A lock left by a dead process is taken over; a live holder keeps it. Creating by link() and
// clearing by rename() keep every step atomic, so two takers of a stale lock never both win.
export function takeServerLock(
  env: NodeJS.ProcessEnv = process.env,
  options: { updating?: boolean; schema?: number } = {},
): LockAttempt {
  const path = serverLockPath(env);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const own: ServerLock = {
    pid: process.pid,
    pidStart: processStart(process.pid) ?? '',
    ...(options.updating ? { updating: true } : {}),
    ...(options.schema === undefined ? {} : { schema: options.schema }),
  };
  const unique = () => `${path}.${process.pid}.${randomBytes(6).toString('hex')}`;
  const draft = unique();
  writeFileSync(draft, JSON.stringify(own), { mode: 0o600 });
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        linkSync(draft, path);
        return {
          release: () => {
            if (readLock(path)?.pid === own.pid) rmSync(path, { force: true });
          },
        };
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error;
      }
      const holder = readLock(path);
      if (alive(holder)) return { heldBy: holder };
      const moved = unique();
      try {
        renameSync(path, moved);
      } catch (error) {
        if (errorCode(error) === 'ENOENT') continue;
        throw error;
      }
      const taken = readLock(moved);
      if (alive(taken)) {
        // Another taker won between the read and the rename: its lock goes back.
        try {
          linkSync(moved, path);
        } finally {
          rmSync(moved, { force: true });
        }
        return { heldBy: taken };
      }
      rmSync(moved, { force: true });
    }
  } finally {
    rmSync(draft, { force: true });
  }
  throw new SystemError(`Cannot take the server lock ${path}`);
}
