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

export function processMatches(processId: number, start: string): boolean {
  return processAlive(processId) && processStart(processId) === start;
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
