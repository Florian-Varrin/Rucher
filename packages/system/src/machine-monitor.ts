import {
  type CpuTimes,
  type MemoryReading,
  processors,
  readCpuTimes,
  readMemory,
  readSensors,
  type SensorReading,
} from './machine.ts';
import { type MarkCache, processTable } from './process-table.ts';
import { CPU_WINDOW_MS, type TreeState, type TreeUsage, treeUsage } from './process-usage.ts';

export interface MachineReading {
  // Milliseconds since the epoch.
  at: number;
  // The share of all processors in use lately, 0 to 1; absent on the first.
  cpu?: number;
  processors: number;
  memory: MemoryReading;
  sensors: SensorReading[];
}

export interface ProcessOwner {
  session: string;
  // Absent for a session's own conversation.
  agent?: number;
}

export interface OwnerUsage extends TreeUsage {
  owner: ProcessOwner;
}

export interface MachineMonitorOptions {
  procRoot?: string;
  sysRoot?: string;
  platform?: NodeJS.Platform;
  intervalMs?: number;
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
   * For how long a sensor has stayed within `margin` °C of its critical point. A reading that
   * misses it says nothing, unless it stays missing.
   */
  nearFor(sensor: string, margin: number): number;
  /** A process carrying `PROCESS_MARK=mark` was started for this owner. */
  track(owner: ProcessOwner, mark: string, pid: number): void;
  /** The owners with a process still running, those left behind by a stopped agent included. */
  usage(): OwnerUsage[];
  /** Called after each reading, its processes read. */
  onReading(listener: () => void): () => void;
}

export const MACHINE_INTERVAL_MS = 5000;
const HISTORY_MS = 10 * 60_000;

interface Tracked extends TreeState {
  owner: ProcessOwner;
  usage?: TreeUsage | undefined;
}

export function createMachineMonitor(options: MachineMonitorOptions = {}): MachineMonitor {
  const roots = {
    procRoot: options.procRoot ?? '/proc',
    sysRoot: options.sysRoot ?? '/sys',
    platform: options.platform ?? process.platform,
  };
  const interval = options.intervalMs ?? MACHINE_INTERVAL_MS;
  const now = options.now ?? Date.now;
  const history: MachineReading[] = [];
  const tracked = new Map<string, Tracked>();
  const marks: MarkCache = new Map();
  let previous: { times: CpuTimes; at: number } | undefined;
  let cpu: number | undefined;
  let running: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  const listeners = new Set<() => void>();

  async function readProcesses(at: number): Promise<void> {
    // A mark added while the table is read may belong to a process it misses.
    const listed = [...tracked].map(([key, entry]) => ({
      key,
      entry,
      marks: entry.roots.size,
      pending: [...entry.roots.keys()],
    }));
    if (listed.length === 0) return;
    const rows = await processTable(roots, marks);
    if (!rows) return;
    for (const { key, entry, marks: count, pending } of listed) {
      entry.usage = treeUsage(entry, rows, at);
      // A root this table misses has ended: its pid may go to another process.
      for (const mark of pending) entry.roots.set(mark, undefined);
      if (!entry.usage && entry.roots.size === count) tracked.delete(key);
    }
  }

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
    history.push({
      at,
      ...(cpu === undefined ? {} : { cpu }),
      processors: processors(),
      memory,
      sensors,
    });
    while (history[0]!.at < at - HISTORY_MS) history.shift();
    await readProcesses(at);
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
      tick();
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
    sample,
    reading: () => history.at(-1),
    heldFor: held,
    nearFor: (sensor, margin) =>
      held((reading) => {
        const found = reading.sensors.find(({ id }) => id === sensor);
        return found && found.critical - found.temperature <= margin;
      }),
    track(owner, mark, pid) {
      const key = `${owner.session}/${owner.agent ?? ''}`;
      const entry = tracked.get(key) ?? { owner, roots: new Map(), seen: new Map() };
      entry.roots.set(mark, pid);
      tracked.set(key, entry);
    },
    onReading(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    usage: () =>
      [...tracked.values()].flatMap(({ owner, usage }) => (usage ? [{ owner, ...usage }] : [])),
  };
}
