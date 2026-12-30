import type { ProcessRow } from './process-table.ts';

export interface ProcessRef {
  pid: number;
  start: string;
}

export interface TreeUsage {
  // Processors kept busy since the previous reading, 1 being one; absent on the first.
  cpu?: number;
  // Bytes.
  memory: number;
  processes: ProcessRef[];
}

export interface Seen {
  parent: number;
  time: number;
}

// What one owner's processes were at the previous reading.
export interface TreeState {
  // Each mark with the process it was set on, until that process has been seen: the pid may
  // later be another's.
  roots: Map<string, number | undefined>;
  seen: Map<string, Seen>;
  at?: number;
  cpu?: number | undefined;
}

// Processor time moves in ticks: over less, its share means nothing.
export const CPU_WINDOW_MS = 1000;

// The marked processes, those already counted, and all their descendants.
function members(state: TreeState, rows: readonly ProcessRow[]): ProcessRow[] {
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows) {
    const siblings = children.get(row.parent);
    if (siblings) siblings.push(row);
    else children.set(row.parent, [row]);
  }
  const found = new Set<ProcessRow>();
  const present = new Set<string>();
  for (const row of rows) {
    const mark = row.mark();
    let member = (mark !== undefined && state.roots.has(mark)) || state.seen.has(row.key);
    for (const [name, pid] of state.roots) {
      if (pid !== row.pid) continue;
      state.roots.set(name, undefined);
      member = true;
    }
    if (member) found.add(row);
  }
  for (const row of found) {
    if (present.has(row.key)) continue;
    present.add(row.key);
    for (const child of children.get(row.pid) ?? []) found.add(child);
  }
  return [...found];
}

// A child that ended since passes its whole time to the member that waited for it, so what was
// already counted of it comes off.
function alreadyCounted(state: TreeState, current: readonly ProcessRow[]): number {
  const alive = new Set(current.map((row) => row.key));
  const living = new Set(current.map((row) => row.pid));
  const gone = new Map(
    [...state.seen]
      .filter(([key]) => !alive.has(key))
      .map(([key, seen]) => [Number(key.split(':')[0]), seen]),
  );
  let total = 0;
  for (const seen of gone.values()) {
    let { parent } = seen;
    while (gone.has(parent)) parent = gone.get(parent)!.parent;
    if (living.has(parent)) total += seen.time;
  }
  return total;
}

/** Reads one owner's tree from the machine's processes and keeps it for the next reading. */
export function treeUsage(
  state: TreeState,
  rows: readonly ProcessRow[],
  at: number,
): TreeUsage | undefined {
  const current = members(state, rows);
  if (current.length === 0) return undefined;
  const elapsed = state.at === undefined ? undefined : at - state.at;
  if (elapsed !== undefined && elapsed >= 0 && elapsed < CPU_WINDOW_MS) {
    // Remembered as members, with all their time still to count.
    for (const row of current) {
      if (!state.seen.has(row.key)) state.seen.set(row.key, { parent: row.parent, time: 0 });
    }
  } else {
    let used = current[0]!.childTimes ? -alreadyCounted(state, current) : 0;
    for (const row of current) used += row.time - (state.seen.get(row.key)?.time ?? 0);
    state.cpu =
      elapsed !== undefined && elapsed > 0 ? Math.max(0, used) / (elapsed / 1000) : undefined;
    state.seen = new Map(current.map((row) => [row.key, { parent: row.parent, time: row.time }]));
    state.at = at;
  }
  return {
    ...(state.cpu === undefined ? {} : { cpu: state.cpu }),
    memory: current.reduce((sum, row) => sum + row.memory(), 0),
    processes: current.map(({ pid, start }) => ({ pid, start })),
  };
}
