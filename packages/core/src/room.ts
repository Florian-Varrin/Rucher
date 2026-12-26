import {
  followedSensors,
  type MachineLimit,
  machineSettings,
  type MachineSettings,
} from '@rucher/config';
import { RucherError } from '@rucher/protocol';
import type { MachineMonitor } from '@rucher/system';
import { globalConfig } from './config.ts';

/** How long what has no room is passed by lighter ones, before nothing passes it. */
export const PATIENCE_MS = 10 * 60_000;
export const ROOM_FULL = 'the room is full';

export interface Waiting {
  key: string;
  // Points.
  cost: number;
  // Milliseconds since the epoch.
  since: number;
  // Starting it takes one of the few boot slots.
  boot: boolean;
}

export interface RoomState {
  // Points nothing takes.
  free: number;
  // The limit that is close, if one is.
  close: string | undefined;
  bootSlots: number;
  now: number;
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

export const plainDecider: Decider = ({ free, close, bootSlots, now, waiting }) => {
  const choices: RoomChoices = { start: [], held: new Map() };
  let room = free;
  let slots = bootSlots;
  let blocked = false;
  for (const { key, cost, since, boot } of waiting) {
    if (close) choices.held.set(key, close);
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
    }
  }
  return choices;
};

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

/** Why the machine is past a limit, if it is. A limit on the processors is optional. */
export function limitPassed(
  monitor: MachineMonitor,
  limit: MachineLimit & { cpu?: number },
  ignoredSensors: readonly string[],
): string | undefined {
  const reading = monitor.reading();
  if (!reading) return undefined;
  const { total, available } = reading.memory;
  if (total > 0 && (available / total) * 100 < limit.availableMemory) return 'memory is low';
  const duration = limit.seconds * 1000;
  for (const sensor of followedSensors(reading.sensors, ignoredSensors)) {
    if (sensor.critical - sensor.temperature > limit.margin) continue;
    if (monitor.nearFor(sensor.id, limit.margin) >= duration) return `${sensor.name} is too hot`;
  }
  const share = limit.cpu;
  if (share !== undefined) {
    const above = ({ cpu }: { cpu?: number }) => cpu !== undefined && cpu * 100 > share;
    if (above(reading) && monitor.heldFor(above) >= duration) return 'the processors are busy';
  }
  return undefined;
}
