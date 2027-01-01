import {
  type CpuTimes,
  type MemoryReading,
  processors,
  readCpuTimes,
  readMemory,
  readSensors,
  type SensorReading,
} from './machine.ts';
import { createProcessTable, type ProcessRow } from './process-table.ts';
import {
  adopt,
  CPU_WINDOW_MS,
  type MachineUse,
  memoryOf,
  members,
  newTree,
  ProcessorUse,
  type ProcessTree,
  type TreeUsage,
} from './process-usage.ts';

export interface MachineReading {
  // Milliseconds since the epoch.
  at: number;
  // The share of all processors in use lately, 0 to 1; absent on the first.
  cpu?: number;
  processors: number;
  memory: MemoryReading;
  sensors: SensorReading[];
  // What every program outside Rucher uses together. Absent when it could not all be read, and
  // where Rucher's own programs cannot all be told from the others.
  others?: MachineUse;
  // What Rucher's own use together; absent as `others` is.
  rucher?: MachineUse;
  // Set when the processes could not be listed: `usage` and `commands` still tell the last listed.
  unlisted?: true;
}

export interface ProcessOwner {
  session: string;
  // Absent for a session's own conversation.
  agent?: number;
}

export interface OwnerUsage extends TreeUsage {
  owner: ProcessOwner;
}

export interface CommandUsage extends OwnerUsage {
  mark: string;
}

export interface MachineMonitorOptions {
  procRoot?: string;
  sysRoot?: string;
  platform?: NodeJS.Platform;
  intervalMs?: number;
  // The process at the root of Rucher's own.
  self?: number;
  now?: () => number;
  log?: (line: string) => void;
}

export interface MachineMonitor {
  // Reads every interval from now on.
  start(): void;
  stop(): void;
  sample(): Promise<void>;
  reading(): MachineReading | undefined;
  /** For how long, in milliseconds, every reading up to the last one has passed the test. */
  heldFor(test: (reading: MachineReading) => boolean): number;
  /**
   * For how long a sensor has stayed at `level` °C or more. A reading that misses it says
   * nothing, unless it stays missing.
   */
  aboveFor(sensor: string, level: number): number;
  /** A process carrying `PROCESS_MARK=mark` was started for this owner. */
  track(owner: ProcessOwner, mark: string, pid: number): void;
  /** A heavy command carrying `COMMAND_MARK=mark` was started by this owner. */
  trackCommand(owner: ProcessOwner, mark: string, pid: number): void;
  /**
   * The owners with a process still running, those left behind by a stopped agent included.
   * Their heavy commands are left out.
   */
  usage(): OwnerUsage[];
  /**
   * What an owner uses without its heavy commands, as last read: nothing at all once it has no
   * process left, undefined when that could not be measured or has not been yet.
   */
  useOf(owner: ProcessOwner): MachineUse | undefined;
  /** The heavy commands still running, each apart from its owner. */
  commands(): CommandUsage[];
  /** Called after each reading, its processes read. */
  onReading(listener: () => void): () => void;
}

export const MACHINE_INTERVAL_MS = 5000;
const HISTORY_MS = 10 * 60_000;
// A program is noticed while what started it still runs, which a reading may come too late for.
const NOTICE_MS = 1000;

interface Tracked {
  owner: ProcessOwner;
  tree: ProcessTree;
  usage?: TreeUsage | undefined;
}

const ownerKey = ({ session, agent }: ProcessOwner) => `${session}/${agent ?? ''}`;

const RUCHER = 'rucher';
const OTHERS = 'others';

export function createMachineMonitor(options: MachineMonitorOptions = {}): MachineMonitor {
  const roots = {
    procRoot: options.procRoot ?? '/proc',
    sysRoot: options.sysRoot ?? '/sys',
    platform: options.platform ?? process.platform,
  };
  const interval = options.intervalMs ?? MACHINE_INTERVAL_MS;
  const now = options.now ?? Date.now;
  const history: MachineReading[] = [];
  const owners = new Map<string, Tracked>();
  // Those followed until they had no process left.
  const ended = new Set<string>();
  const commands = new Map<string, Tracked>();
  const rucher = newTree([['', options.self ?? process.pid]]);
  const table = createProcessTable(roots);
  const processorUse = new ProcessorUse();
  let previous: { times: CpuTimes; at: number } | undefined;
  let cpu: number | undefined;
  let running: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let noticing: NodeJS.Timeout | undefined;
  const listeners = new Set<() => void>();

  // A command before its owner, whose processes hold it.
  const everyTracked = () => [
    ...[...commands].map(([key, entry]) => ({
      group: `command ${key}`,
      entry,
      claims: (row: ProcessRow) => entry.tree.roots.has(row.tags().command ?? ''),
      forget: () => commands.delete(key),
    })),
    ...[...owners].map(([key, entry]) => ({
      group: `owner ${key}`,
      entry,
      claims: (row: ProcessRow) => entry.tree.roots.has(row.tags().mark ?? ''),
      forget: () => {
        owners.delete(key);
        ended.add(key);
      },
    })),
  ];
  const isRucher = (row: ProcessRow) => row.tags().rucher;

  async function readProcesses(reading: MachineReading): Promise<void> {
    // A mark added while the table is read may belong to a process it misses.
    const listed = everyTracked().map((one) => ({
      ...one,
      marks: one.entry.tree.roots.size,
      pending: [...one.entry.tree.roots.keys()],
    }));
    const list = await table.read({ ps: listed.length > 0 });
    if (!list) {
      if (listed.length > 0) reading.unlisted = true;
      return;
    }
    const { rows, tagged } = list;
    const taken = new Set<ProcessRow>();
    const groups = new Map<string, ProcessRow[]>();
    const take = (group: string, tree: ProcessTree, claims: (row: ProcessRow) => boolean) => {
      const found = members(tree, rows, { claims, taken });
      for (const row of found) taken.add(row);
      groups.set(group, found);
    };
    for (const { group, entry, claims } of listed) take(group, entry.tree, claims);
    take(RUCHER, rucher, isRucher);
    const others = rows.filter((row) => !taken.has(row));
    groups.set(OTHERS, others);

    const shares = processorUse.read(groups, reading.at, OTHERS);
    const used = (group: string, of: ProcessRow[]) => {
      const share = shares.get(group);
      return { ...(share === undefined ? {} : { cpu: share }), ...memoryOf(of) };
    };
    for (const { group, entry, marks, pending, forget } of listed) {
      const found = groups.get(group)!;
      entry.usage =
        found.length > 0
          ? { ...used(group, found), processes: found.map(({ pid, start }) => ({ pid, start })) }
          : undefined;
      // A root this table misses has ended: its pid may go to another process.
      for (const mark of pending) entry.tree.roots.set(mark, undefined);
      if (!entry.usage && entry.tree.roots.size === marks) forget();
    }
    if (!tagged) return;
    const { partial, ...use } = used(OTHERS, others);
    if (!partial) reading.others = use;
    const own = [...groups].filter(([group]) => group !== OTHERS);
    const held = memoryOf(own.flatMap(([, of]) => of));
    if (held.partial) return;
    const busy = own.map(([group]) => shares.get(group));
    reading.rucher = {
      ...(busy.every((share) => share !== undefined)
        ? { cpu: busy.reduce((sum, share) => sum + share, 0) }
        : {}),
      memory: held.memory,
    };
  }

  function notice(): void {
    if (owners.size === 0) return;
    const rows = table.fresh();
    if (rows.length === 0) return;
    for (const { entry, claims } of everyTracked()) adopt(entry.tree, rows, { claims });
    adopt(rucher, rows, { claims: isRucher });
  }

  function track(
    into: Map<string, Tracked>,
    key: string,
    owner: ProcessOwner,
    root: [string, number],
  ) {
    const entry = into.get(key) ?? { owner, tree: newTree() };
    entry.tree.roots.set(...root);
    into.set(key, entry);
  }

  const usageOf = ({ owner, usage }: Tracked) => (usage ? [{ owner, ...usage }] : []);

  async function read(): Promise<void> {
    const [times, memory, sensors] = await Promise.all([
      readCpuTimes(roots),
      readMemory(roots),
      readSensors(roots.sysRoot),
    ]);
    const at = now();
    const window = previous ? at - previous.at : undefined;
    if (window === undefined || window < 0 || window >= CPU_WINDOW_MS) {
      const total = previous ? times.total - previous.times.total : 0;
      cpu =
        total > 0
          ? Math.min(1, Math.max(0, (times.busy - previous!.times.busy) / total))
          : undefined;
      previous = { times, at };
    }
    // The clock was set back: what is dated later cannot be counted from.
    while (history.length > 0 && history.at(-1)!.at > at) history.pop();
    const reading: MachineReading = {
      at,
      ...(cpu === undefined ? {} : { cpu }),
      processors: processors(),
      memory,
      sensors,
    };
    history.push(reading);
    while (history[0]!.at < at - HISTORY_MS) history.shift();
    await readProcesses(reading);
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        options.log?.(`reading not handled: ${(error as Error).message}`);
      }
    }
  }

  function sample(): Promise<void> {
    running ??= read().finally(() => (running = undefined));
    return running;
  }

  // An undefined verdict skips the reading.
  function held(test: (reading: MachineReading) => boolean | undefined): number {
    const newest = history.at(-1);
    if (!newest) return 0;
    let until: number | undefined;
    let since = newest.at;
    for (let index = history.length - 1; index >= 0; index -= 1) {
      const reading = history[index]!;
      // Nothing is known of a gap, such as a machine asleep.
      if (since - reading.at > interval * 3) break;
      const passed = test(reading);
      if (passed === undefined) continue;
      if (!passed) break;
      until ??= reading.at;
      since = reading.at;
    }
    return until === undefined ? 0 : until - since;
  }

  return {
    start() {
      if (timer) return;
      const tick = () =>
        void sample().catch((error: Error) => options.log?.(`machine not read: ${error.message}`));
      timer = setInterval(tick, interval);
      timer.unref();
      noticing = setInterval(notice, NOTICE_MS);
      noticing.unref();
      tick();
    },
    stop() {
      clearInterval(timer);
      clearInterval(noticing);
      timer = undefined;
    },
    sample,
    reading: () => history.at(-1),
    heldFor: held,
    aboveFor: (sensor, level) =>
      held((reading) => {
        const found = reading.sensors.find(({ id }) => id === sensor);
        return found && found.temperature >= level;
      }),
    track(owner, mark, pid) {
      const key = ownerKey(owner);
      ended.delete(key);
      track(owners, key, owner, [mark, pid]);
    },
    trackCommand: (owner, mark, pid) => track(commands, mark, owner, [mark, pid]),
    onReading(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    usage: () => [...owners.values()].flatMap(usageOf),
    useOf(owner) {
      if (history.at(-1)?.unlisted) return undefined;
      const key = ownerKey(owner);
      if (ended.has(key)) return { cpu: 0, memory: 0 };
      const usage = owners.get(key)?.usage;
      if (!usage || usage.partial) return undefined;
      const { cpu: share, memory } = usage;
      return { ...(share === undefined ? {} : { cpu: share }), memory };
    },
    commands: () =>
      [...commands].flatMap(([mark, entry]) => usageOf(entry).map((one) => ({ ...one, mark }))),
  };
}
