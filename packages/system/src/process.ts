import { readFileSync } from 'node:fs';
import { runCommand } from './run.ts';

export function processAlive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function linuxStart(processId: number): string | null {
  try {
    const stat = readFileSync(`/proc/${processId}/stat`, 'utf8');
    // The command name may hold spaces and parentheses: fields are counted after its last ')'.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ticks = fields[19];
    const bootTime = /^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1];
    return ticks && bootTime ? `${bootTime}+${ticks}` : null;
  } catch {
    return null;
  }
}

/**
 * When the process started, as an opaque stamp: a PID reused by another process gets another
 * stamp, so a PID plus its stamp names one process. Null when the process is gone.
 */
export function processStart(
  processId: number,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform === 'linux') return linuxStart(processId);
  const result = runCommand('ps', ['-o', 'lstart=', '-p', String(processId)]);
  const started = result.status === 0 ? result.stdout.trim() : '';
  return started || null;
}

const CLOCK_STEP_SECONDS = 60;

// Setting the clock moves Linux's boot time, and so the stamp of a process that still runs.
export function sameStart(one: string, other: string): boolean {
  if (one === other) return true;
  const [a, b] = [one, other].map((stamp) => /^(\d+)\+(\d+)$/.exec(stamp));
  if (!a || !b || a[2] !== b[2]) return false;
  return Math.abs(Number(a[1]) - Number(b[1])) <= CLOCK_STEP_SECONDS;
}

export function processMatches(processId: number, start: string): boolean {
  const current = processAlive(processId) ? processStart(processId) : null;
  return current !== null && sameStart(current, start);
}

/** Whether a process is held by a stop signal: it lives, and can do nothing. */
export function processHeld(
  processId: number,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${processId}/stat`, 'utf8');
      return stat.slice(stat.lastIndexOf(')') + 2).startsWith('T');
    } catch {
      return false;
    }
  }
  const result = runCommand('ps', ['-o', 'state=', '-p', String(processId)]);
  return result.status === 0 && result.stdout.trim().startsWith('T');
}

/** The parent of a process, null when it is gone. */
export function processParent(
  processId: number,
  platform: NodeJS.Platform = process.platform,
): number | null {
  let parent = '';
  if (platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${processId}/stat`, 'utf8');
      parent = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1] ?? '';
    } catch {
      return null;
    }
  } else {
    const result = runCommand('ps', ['-o', 'ppid=', '-p', String(processId)]);
    if (result.status === 0) parent = result.stdout.trim();
  }
  const id = Number(parent);
  return Number.isInteger(id) && id > 0 ? id : null;
}
