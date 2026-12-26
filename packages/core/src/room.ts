import {
  followedSensors,
  type MachineLimit,
  machineSettings,
  type MachineSettings,
} from '@rucher/config';
import { RucherError } from '@rucher/protocol';
import type { PassedLimit } from '@rucher/render';
import type { MachineMonitor } from '@rucher/system';
import { globalConfig } from './config.ts';

/** How long what has no room is passed by lighter ones, before nothing passes it. */
export const PATIENCE_MS = 10 * 60_000;
export const ROOM_FULL = 'the room is full';
/** How long no limit must be passed before a paused agent starts again. */
export const CALM_MS = 2 * 60_000;
const NOT_CALM = 'the machine has not been calm for long enough';
const PAUSED_FIRST = 'a paused agent goes first';
// Under these, pausing an agent would change nothing.
const BUSY_CPU = 0.25;
const HELD_MEMORY = 200 * 1024 ** 2;
const IDLE_HELD_MEMORY = 1024 ** 3;
const MEMORY_STEP = 100 * 1024 ** 2;
export const LOW_MEMORY = 'memory is low';

export interface Waiting {
  key: string;
  // Points.
  cost: number;
  // Milliseconds since the epoch.
  since: number;
  // Starting it takes one of the few boot slots.
  boot: boolean;
  paused?: boolean;
}

export interface RoomState {
  // Points nothing takes.
  free: number;
  // The limit that is close, if one is.
  close: string | undefined;
  bootSlots: number;
  now: number;
  // No limit was passed lately; true when absent.
  calm?: boolean;
  // In the order they asked.
  waiting: readonly Waiting[];
}

export interface RoomChoices {
  start: string[];
  // Those without room, each with why. One that only waits for a boot slot is in neither.
  held: Map<string, string>;
}

/** What chooses who starts: the single place to put another decider. */
export type Decider = (state: RoomState) => RoomChoices;

export const plainDecider: Decider = ({ free, close, bootSlots, now, calm = true, waiting }) => {
  // What was paused goes first, and nothing new starts while one still waits.
  const paused = waiting.filter((one) => one.paused);
  const choices: RoomChoices = { start: [], held: new Map() };
  let room = free;
  let slots = bootSlots;
  let blocked = false;
  for (const { key, cost, since, boot, paused: resumed } of paused.length > 0 ? paused : waiting) {
    if (close) choices.held.set(key, close);
    else if (resumed && !calm) choices.held.set(key, NOT_CALM);
    else if (blocked) choices.held.set(key, 'an older agent waits for its room');
    else if (cost > room) {
      choices.held.set(key, ROOM_FULL);
      blocked = now - since >= PATIENCE_MS;
    } else {
      // Its points are kept while it waits for a slot.
      room -= cost;
      if (boot && slots === 0) continue;
      if (boot) slots -= 1;
      choices.start.push(key);
      // One at a time: its effect on the machine shows before the next.
      if (resumed) break;
    }
  }
  if (paused.length > 0) {
    for (const one of waiting) {
      if (!one.paused) choices.held.set(one.key, close ?? (calm ? PAUSED_FIRST : NOT_CALM));
    }
  }
  return choices;
};

export interface Costing {
  agent: number;
  // Processors kept busy, and bytes held, by all it runs.
  cpu: number;
  memory: number;
  // Milliseconds since the epoch.
  startedAt: number;
  idle: boolean;
  handedIn: boolean;
}

/**
 * Those worth pausing, the first to pause first: what costs the most of what is short, then the
 * one started last. What a handed in agent left may be in use: only an emergency takes it.
 */
export function pauseOrder(
  running: readonly Costing[],
  by: 'cpu' | 'memory',
  { emergency = false }: { emergency?: boolean } = {},
): number[] {
  const cost = (one: Costing) =>
    by === 'cpu' ? Math.round(one.cpu * 10) : Math.round(one.memory / MEMORY_STEP);
  return running
    .filter((one) => emergency || !one.handedIn)
    .filter((one) =>
      by === 'cpu'
        ? one.cpu >= BUSY_CPU
        : one.memory >= (one.idle ? IDLE_HELD_MEMORY : HELD_MEMORY),
    )
    .sort((a, b) => cost(b) - cost(a) || b.startedAt - a.startedAt)
    .map(({ agent }) => agent);
}

/** A broken config file is reported where it is loaded on purpose: the defaults stand in here. */
export function roomSettings(env: NodeJS.ProcessEnv, monitor: MachineMonitor): MachineSettings {
  const reading = monitor.reading();
  const size = { processors: reading?.processors ?? 0, memory: reading?.memory.total ?? 0 };
  try {
    return machineSettings(globalConfig(env), size);
  } catch (error) {
    if (!(error instanceof RucherError)) throw error;
    return machineSettings(new Map(), size);
  }
}

function hotReading(
  monitor: MachineMonitor,
  limit: MachineLimit,
  ignoredSensors: readonly string[],
) {
  const sensors = followedSensors(monitor.reading()?.sensors ?? [], ignoredSensors);
  return sensors.find(
    (sensor) =>
      sensor.critical - sensor.temperature <= limit.margin &&
      monitor.nearFor(sensor.id, limit.margin) >= limit.seconds * 1000,
  );
}

/** The name of a sensor past the limit. */
export function hotSensor(
  monitor: MachineMonitor,
  limit: MachineLimit,
  ignoredSensors: readonly string[],
): string | undefined {
  return hotReading(monitor, limit, ignoredSensors)?.name;
}

/** The limit the machine is past, as measured. A limit on the processors is optional. */
export function passedLimit(
  monitor: MachineMonitor,
  limit: MachineLimit & { cpu?: number },
  ignoredSensors: readonly string[],
): PassedLimit | undefined {
  const reading = monitor.reading();
  if (!reading) return undefined;
  const { total, available } = reading.memory;
  const share = total > 0 ? (available / total) * 100 : 100;
  if (share < limit.availableMemory) {
    return { limit: 'memory', available: share, least: limit.availableMemory };
  }
  const hot = hotReading(monitor, limit, ignoredSensors);
  if (hot) {
    const { id, name, temperature, critical } = hot;
    const seconds = monitor.nearFor(id, limit.margin) / 1000;
    return { limit: 'sensor', name, temperature, critical, seconds };
  }
  const most = limit.cpu;
  if (most === undefined) return undefined;
  const above = ({ cpu }: { cpu?: number }) => cpu !== undefined && cpu * 100 > most;
  if (!above(reading)) return undefined;
  const held = monitor.heldFor(above);
  if (held < limit.seconds * 1000) return undefined;
  return { limit: 'cpu', used: reading.cpu! * 100, most, seconds: held / 1000 };
}

/** Why the machine is past a limit, if it is: the same words for as long as it is. */
export function limitPassed(
  monitor: MachineMonitor,
  limit: MachineLimit & { cpu?: number },
  ignoredSensors: readonly string[],
): string | undefined {
  const passed = passedLimit(monitor, limit, ignoredSensors);
  if (!passed) return undefined;
  if (passed.limit === 'memory') return LOW_MEMORY;
  return passed.limit === 'sensor' ? `${passed.name} is too hot` : 'the processors are busy';
}
