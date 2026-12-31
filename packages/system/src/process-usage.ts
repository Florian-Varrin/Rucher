import type { ProcessRow } from './process-table.ts';

export interface ProcessRef {
  pid: number;
  start: string;
}

export interface MachineUse {
  // Processors kept busy since the previous reading, 1 being one; absent on the first.
  cpu?: number;
  // Bytes.
  memory: number;
}

export interface TreeUsage extends MachineUse {
  // Set when the memory of some of them could not be read: there is more.
  partial?: true;
  processes: ProcessRef[];
}

/** What ties processes to one owner, those that lost their parent and their mark included. */
export interface ProcessTree {
  // Each mark with the process it was set on, until that process has been seen: the pid may
  // later be another's.
  roots: Map<string, number | undefined>;
  // The keys of its processes at the previous reading, and of those noticed since.
  seen: Set<string>;
  // The Unix sessions its processes opened: only what they started can be in one.
  sessions: Set<number>;
}

export const newTree = (roots: [string, number | undefined][] = []): ProcessTree => ({
  roots: new Map(roots),
  seen: new Set(),
  sessions: new Set(),
});

export interface MemberOptions {
  // What claims a process, beside what the tree already knows.
  claims: (row: ProcessRow) => boolean;
  // Counted for another owner.
  taken?: ReadonlySet<ProcessRow>;
}

function push<K>(map: Map<K, ProcessRow[]>, key: K, row: ProcessRow): void {
  const rows = map.get(key);
  if (rows) rows.push(row);
  else map.set(key, [row]);
}

// The processes that belong to the tree, and all those they started.
function gather(
  tree: ProcessTree,
  rows: readonly ProcessRow[],
  { claims, taken }: MemberOptions,
): ProcessRow[] {
  const children = new Map<number, ProcessRow[]>();
  const sessions = new Map<number, ProcessRow[]>();
  const found = new Set<ProcessRow>();
  for (const row of rows) {
    // The number of a session is free again once its last process has ended.
    if (row.pid === row.session && !tree.seen.has(row.key)) tree.sessions.delete(row.pid);
  }
  for (const row of rows) {
    if (taken?.has(row)) continue;
    push(children, row.parent, row);
    if (row.session !== undefined) push(sessions, row.session, row);
    let member =
      tree.seen.has(row.key) ||
      (row.session !== undefined && tree.sessions.has(row.session)) ||
      claims(row);
    for (const [mark, pid] of tree.roots) {
      if (pid !== row.pid) continue;
      tree.roots.set(mark, undefined);
      member = true;
    }
    if (member) found.add(row);
  }
  for (const row of found) {
    for (const child of children.get(row.pid) ?? []) found.add(child);
    if (row.session !== row.pid) continue;
    tree.sessions.add(row.pid);
    for (const other of sessions.get(row.pid) ?? []) found.add(other);
  }
  return [...found];
}

/** The tree's processes among all those of the machine, kept for the next reading. */
export function members(
  tree: ProcessTree,
  rows: readonly ProcessRow[],
  options: MemberOptions,
): ProcessRow[] {
  const current = gather(tree, rows, options);
  tree.seen = new Set(current.map((row) => row.key));
  const open = new Set(rows.map((row) => row.session));
  for (const session of tree.sessions) if (!open.has(session)) tree.sessions.delete(session);
  return current;
}

/** Notes those of the tree among processes that have just appeared. */
export function adopt(
  tree: ProcessTree,
  rows: readonly ProcessRow[],
  options: MemberOptions,
): void {
  const pids = new Set([...tree.seen].map((key) => Number(key.split(':')[0])));
  const claims = (row: ProcessRow) => pids.has(row.parent) || options.claims(row);
  for (const row of gather(tree, rows, { ...options, claims })) tree.seen.add(row.key);
}

// Processor time moves in ticks: over less, its share means nothing.
export const CPU_WINDOW_MS = 1000;

interface Counted {
  pid: number;
  parent: number;
  time: number;
  waited: number;
  started: number | undefined;
  group: string;
}

/** The processors each group of processes keeps busy, from one reading to the next. */
export class ProcessorUse {
  private previous: { at: number; counted: Map<string, Counted>; latest: number } | undefined;
  private shares = new Map<string, number>();

  /**
   * Takes every process of the machine, each in one group. `system` is the group of those that
   * take in processes whose parent is gone.
   */
  read(
    groups: ReadonlyMap<string, readonly ProcessRow[]>,
    at: number,
    system?: string,
  ): Map<string, number> {
    const elapsed = this.previous && at - this.previous.at;
    if (elapsed !== undefined && elapsed >= 0 && elapsed < CPU_WINDOW_MS) return this.shares;
    const counted = new Map<string, Counted>();
    let latest = 0;
    for (const [group, rows] of groups) {
      for (const { key, pid, parent, time, waited, started } of rows) {
        counted.set(key, { pid, parent, time, waited, started, group });
        latest = Math.max(latest, started ?? 0);
      }
    }
    this.shares = new Map();
    if (elapsed !== undefined && elapsed > 0) {
      const used = usedSince(this.previous!, counted, system);
      for (const group of groups.keys()) {
        this.shares.set(group, Math.max(0, used.get(group) ?? 0) / (elapsed / 1000));
      }
    }
    this.previous = { at, counted, latest };
    return this.shares;
  }
}

// A process that ends passes its whole time to the one that waited for it: its parent, or the
// system when it had lost it. What was already counted comes off, and so does all that a process
// was passed when some of it is another group's.
function usedSince(
  { counted: before, latest }: { counted: ReadonlyMap<string, Counted>; latest: number },
  now: ReadonlyMap<string, Counted>,
  system: string | undefined,
): Map<string, number> {
  const used = new Map<string, number>();
  const add = (group: string, time: number) => used.set(group, (used.get(group) ?? 0) + time);
  const passed = new Map<number, number>();
  const living = new Map<number, Counted>();
  for (const [key, one] of now) {
    // One already running at the reading before, which missed it: since when it worked is unknown.
    const missed = one.started !== undefined && one.started < latest;
    const old = before.get(key) ?? (missed ? one : undefined);
    add(one.group, one.time - (old?.time ?? 0));
    living.set(one.pid, one);
    passed.set(one.pid, one.waited - (old?.waited ?? 0));
  }
  const gone = new Map<number, Counted>();
  for (const [key, one] of before) if (!now.has(key)) gone.set(one.pid, one);

  const mixed = new Set<number>();
  const ended = new Map<string, { time: number; above: Set<number> }>();
  for (const one of gone.values()) {
    const own = ended.get(one.group) ?? { time: 0, above: new Set<number>() };
    ended.set(one.group, own);
    own.time += one.time;
    const walked = new Set([one.pid]);
    const orphan = !living.has(one.parent);
    let nearest = true;
    for (let pid = one.parent; !walked.has(pid);) {
      walked.add(pid);
      const alive = living.get(pid);
      const next = alive ?? gone.get(pid);
      if (!next) break;
      if (alive?.group === one.group) own.above.add(pid);
      else if (alive && (nearest || alive.group === system)) mixed.add(pid);
      if (alive && !orphan) break;
      if (alive) nearest = false;
      pid = next.parent;
    }
  }
  for (const pid of mixed) add(living.get(pid)!.group, -passed.get(pid)!);
  for (const [group, { time, above }] of ended) {
    const given = [...above].filter((pid) => !mixed.has(pid));
    add(
      group,
      -Math.min(
        time,
        given.reduce((sum, pid) => sum + passed.get(pid)!, 0),
      ),
    );
  }
  return used;
}

export function memoryOf(rows: readonly ProcessRow[]): Pick<TreeUsage, 'memory' | 'partial'> {
  const read = rows.map((row) => row.memory());
  const memory = read.reduce<number>((sum, bytes) => sum + (bytes ?? 0), 0);
  return { memory, ...(read.includes(undefined) ? { partial: true } : {}) };
}
