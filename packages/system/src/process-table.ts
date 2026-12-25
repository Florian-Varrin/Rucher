import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MachineRoots } from './machine.ts';
import { runAsync } from './run.ts';

// Set on an agent's process and inherited by all it starts, which finds those that left its tree.
export const PROCESS_MARK = 'RUCHER_PROCESS_MARK';

export interface ProcessRow {
  pid: number;
  parent: number;
  // Names one process for as long as it lives: a pid is reused.
  key: string;
  // The stamp `processStart` gives.
  start: string;
  // Seconds of processor.
  time: number;
  // Whether `time` takes in the children it has waited for.
  childTimes: boolean;
  // Read for the members of a tree only.
  memory(): number;
  mark(): string | undefined;
}

// Linux reports process times in USER_HZ, 100 on every architecture Node runs on.
const TICKS_PER_SECOND = 100;

function read(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

// Each process's mark, read once: keyed with its name, which an exec changes.
export type MarkCache = Map<string, string | null>;

function procTable(root: string, cache: MarkCache): ProcessRow[] | undefined {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return undefined;
  }
  const bootTime = /^btime (\d+)$/m.exec(read(join(root, 'stat')) ?? '')?.[1];
  const rows: ProcessRow[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const stat = read(join(root, entry, 'stat'));
    if (!stat) continue;
    // The command name may hold spaces and parentheses: fields are counted after its last ')'.
    const end = stat.lastIndexOf(')');
    const fields = stat.slice(end + 2).split(' ');
    const [utime, stime, cutime, cstime] = fields.slice(11, 15).map(Number);
    const ticks = fields[19]!;
    const named = `${entry}:${ticks}:${stat.slice(stat.indexOf('(') + 1, end)}`;
    seen.add(named);
    rows.push({
      pid: Number(entry),
      parent: Number(fields[1]),
      key: `${entry}:${ticks}`,
      start: `${bootTime}+${ticks}`,
      time: (utime! + stime! + cutime! + cstime!) / TICKS_PER_SECOND,
      childTimes: true,
      // Private memory: shared pages would be counted once for each process of the tree.
      memory: () => {
        const status = read(join(root, entry, 'status')) ?? '';
        const kilobytes = (name: string) =>
          Number(new RegExp(`^${name}:\\s+(\\d+) kB$`, 'm').exec(status)?.[1] ?? 0);
        return (kilobytes('RssAnon') + kilobytes('VmSwap')) * 1024;
      },
      mark: () => {
        let mark = cache.get(named);
        if (mark === undefined) {
          // Another user's process refuses the read.
          const environ = read(join(root, entry, 'environ')) ?? '';
          const prefix = `${PROCESS_MARK}=`;
          const variable = environ.split('\0').find((item) => item.startsWith(prefix));
          mark = variable ? variable.slice(prefix.length) : null;
          cache.set(named, mark);
        }
        return mark ?? undefined;
      },
    });
  }
  for (const key of cache.keys()) if (!seen.has(key)) cache.delete(key);
  return rows;
}

// `[[dd-]hh:]mm:ss[.cc]`
function seconds(time: string): number {
  const [clock = '', days] = time.split('-').reverse();
  const value = clock.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
  return value + Number(days ?? 0) * 86_400;
}

export function parsePs(output: string): ProcessRow[] {
  return output.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d:.-]+)\s+(.+?)\s*$/.exec(line);
    if (!match) return [];
    const [, pid, parent, kilobytes, time, start] = match;
    return {
      pid: Number(pid),
      parent: Number(parent),
      key: `${pid}:${start}`,
      start: start!,
      time: seconds(time!),
      childTimes: false,
      memory: () => Number(kilobytes) * 1024,
      mark: () => undefined,
    };
  });
}

/** Every process of the machine; undefined when it cannot be listed. */
export async function processTable(
  { procRoot, platform }: MachineRoots,
  cache: MarkCache,
): Promise<ProcessRow[] | undefined> {
  const rows = procTable(procRoot, cache);
  if (rows?.length) return rows;
  if (platform === 'win32') return undefined;
  const result = await runAsync('ps', ['-A', '-o', 'pid=,ppid=,rss=,time=,lstart=']);
  return result.status === 0 ? parsePs(result.stdout.toString()) : undefined;
}
