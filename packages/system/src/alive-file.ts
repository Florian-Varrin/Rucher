import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { uptime } from 'node:os';
import { dirname, join } from 'node:path';
import type { SensorReading } from './machine.ts';
import { rucherPaths } from './paths.ts';

/** The last sign of life of the server, read by the next one to say what stopped the agents. */
export interface AliveMark {
  // When the machine started and when the mark was written, in milliseconds since the epoch.
  boot: number;
  at: number;
  // Where the system names each boot: the times move when the clock is set.
  bootId?: string | undefined;
  // The server stopped by itself, on request.
  clean: boolean;
  // The request was a termination signal, as a shutting down machine sends.
  signal?: boolean | undefined;
  // What an automatic resume has still to take up: agents, and sessions whose main was mid-turn.
  owed?: number[] | undefined;
  mains?: string[] | undefined;
  // When the server last resumed by itself, until it has run for a while.
  resumedAt?: number | undefined;
  // How many times in a row a server crashed soon after resuming by itself.
  crashes?: number | undefined;
  // The sensor then nearest its critical point.
  hottest?: (Pick<SensorReading, 'name' | 'temperature'> & { critical: number }) | undefined;
}

export function machineBootTime(): number {
  try {
    const seconds = /^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1];
    if (seconds) return Number(seconds) * 1000;
  } catch {
    // No /proc: the uptime gives it.
  }
  return Date.now() - uptime() * 1000;
}

export function machineBootId(): string | undefined {
  try {
    return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

function alivePath(env: NodeJS.ProcessEnv): string {
  return join(rucherPaths(env).state, 'server.alive.json');
}

export function readAliveMark(env: NodeJS.ProcessEnv): AliveMark | undefined {
  try {
    const mark = JSON.parse(readFileSync(alivePath(env), 'utf8')) as Partial<AliveMark>;
    return Number.isFinite(mark.boot) && Number.isFinite(mark.at) ? (mark as AliveMark) : undefined;
  } catch {
    return undefined;
  }
}

export function writeAliveMark(env: NodeJS.ProcessEnv, mark: AliveMark): void {
  const path = alivePath(env);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Flushed then renamed: the machine may lose power at any time.
  writeFileSync(`${path}.tmp`, JSON.stringify(mark), { mode: 0o600, flush: true });
  renameSync(`${path}.tmp`, path);
}
