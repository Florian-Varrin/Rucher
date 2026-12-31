import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MachineRoots } from './machine.ts';
import { runAsync } from './run.ts';

// Set on an agent's process and inherited by all it starts, which finds those that left its tree.
export const PROCESS_MARK = 'RUCHER_PROCESS_MARK';
// Set beside it on a heavy command, whose use is told apart from its agent's.
export const COMMAND_MARK = 'RUCHER_COMMAND_MARK';
// Set on a session's process, one opened in a terminal included.
const SESSION_ID = 'RUCHER_SESSION_ID';

export interface ProcessTags {
  mark?: string | undefined;
  command?: string | undefined;
  // Started by Rucher, whoever it was for.
  rucher: boolean;
}

export interface ProcessRow {
  pid: number;
  parent: number;
  // The process that opened its Unix session, which it keeps once that one and its parent are gone.
  session?: number;
  // Names one process for as long as it lives: a pid is reused.
  key: string;
  // The stamp `processStart` gives.
  start: string;
  // When it started, in units that only compare with another row's; absent where it is unknown.
  started?: number;
  // Seconds of processor.
  time: number;
  // The part of `time` that comes from the children it has waited for.
  waited: number;
  // Both read only when asked for. Memory is undefined when it cannot be read, 0 once it is gone.
  memory(): number | undefined;
  tags(): ProcessTags;
}

export interface ProcessList {
  rows: ProcessRow[];
  // Whether the rows carry their tags and sessions.
  tagged: boolean;
}

export interface ProcessTable {
  /** Every process of the machine; undefined when it cannot be listed. */
  read(options?: { ps?: boolean }): Promise<ProcessList | undefined>;
  /** Those that appeared since the last call to either; none without `/proc`. */
  fresh(): ProcessRow[];
}

// Linux reports process times in USER_HZ, 100 on every architecture Node runs on.
const TICKS_PER_SECOND = 100;
const UNTAGGED: ProcessTags = { rucher: false };

function read(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

function tagsOf(environ: string, name: string): ProcessTags {
  const variables = environ.split('\0');
  const value = (variable: string) =>
    variables.find((item) => item.startsWith(`${variable}=`))?.slice(variable.length + 1);
  const mark = value(PROCESS_MARK);
  const command = value(COMMAND_MARK);
  const session = value(SESSION_ID);
  const rucher = [mark, command, session].some(Boolean) || name.startsWith('rucher');
  return rucher ? { mark, command, rucher } : UNTAGGED;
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
      waited: 0,
      memory: () => Number(kilobytes) * 1024,
      tags: () => UNTAGGED,
    };
  });
}

export function createProcessTable({ procRoot, platform }: MachineRoots): ProcessTable {
  // Read once for each process: keyed with its name, which an exec changes.
  const tags = new Map<string, ProcessTags>();
  let known = new Set<string>();

  function list(): string[] | undefined {
    try {
      return readdirSync(procRoot).filter((entry) => /^\d+$/.test(entry));
    } catch {
      return undefined;
    }
  }

  function rowsOf(entries: readonly string[], named?: Set<string>): ProcessRow[] {
    const bootTime = /^btime (\d+)$/m.exec(read(join(procRoot, 'stat')) ?? '')?.[1];
    return entries.flatMap((entry) => {
      const stat = read(join(procRoot, entry, 'stat'));
      if (!stat) return [];
      // The command name may hold spaces and parentheses: fields are counted after its last ')'.
      const end = stat.lastIndexOf(')');
      const name = stat.slice(stat.indexOf('(') + 1, end);
      const fields = stat.slice(end + 2).split(' ');
      const [utime, stime, cutime, cstime] = fields.slice(11, 15).map(Number);
      const ticks = fields[19]!;
      const session = Number(fields[3]);
      const tagKey = `${entry}:${ticks}:${name}`;
      named?.add(tagKey);
      return {
        pid: Number(entry),
        parent: Number(fields[1]),
        // Kernel threads have none.
        ...(session > 0 ? { session } : {}),
        key: `${entry}:${ticks}`,
        start: `${bootTime}+${ticks}`,
        started: Number(ticks),
        time: (utime! + stime! + cutime! + cstime!) / TICKS_PER_SECOND,
        waited: (cutime! + cstime!) / TICKS_PER_SECOND,
        // Private memory: shared pages would be counted once for each process of the tree.
        memory: () => {
          const status = read(join(procRoot, entry, 'status'));
          if (status === undefined) {
            return read(join(procRoot, entry, 'stat')) === undefined ? 0 : undefined;
          }
          const kilobytes = (field: string) =>
            Number(new RegExp(`^${field}:\\s+(\\d+) kB$`, 'm').exec(status)?.[1] ?? 0);
          return (kilobytes('RssAnon') + kilobytes('VmSwap')) * 1024;
        },
        tags: () => {
          const cached = tags.get(tagKey);
          if (cached) return cached;
          // Another user's process refuses the read.
          const environ = read(join(procRoot, entry, 'environ'));
          const found = tagsOf(environ ?? '', name);
          // Empty for a moment while a program is replaced by another.
          if (environ !== '' || session === 0) tags.set(tagKey, found);
          return found;
        },
      };
    });
  }

  return {
    async read({ ps = true } = {}) {
      const entries = list() ?? [];
      const named = new Set<string>();
      const rows = rowsOf(entries, named);
      for (const key of tags.keys()) if (!named.has(key)) tags.delete(key);
      known = new Set(entries);
      if (rows.length > 0) return { rows, tagged: true };
      if (!ps || platform === 'win32') return undefined;
      const result = await runAsync('ps', ['-A', '-o', 'pid=,ppid=,rss=,time=,lstart=']);
      if (result.status !== 0) return undefined;
      return { rows: parsePs(result.stdout.toString()), tagged: false };
    },
    fresh() {
      const entries = list() ?? [];
      const added = entries.filter((entry) => !known.has(entry));
      known = new Set(entries);
      return added.length > 0 ? rowsOf(added) : [];
    },
  };
}
