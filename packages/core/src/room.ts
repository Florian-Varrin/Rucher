import {
  followedSensors,
  type MachineLimit,
  machineSettings,
  type MachineSize,
  type MachineSettings,
  type MachineStage,
  parseConfig,
  sensorLevel,
  type Source,
} from '@rucher/config';
import { RucherError } from '@rucher/protocol';
import { type PassedLimit, ROOM_FULL } from '@rucher/render';
import type { MachineMonitor, SensorReading } from '@rucher/system';
import { globalConfig } from './config.ts';
import { globalConfigProblem } from './config-store.ts';

/** How long what has no room is passed by lighter ones, before nothing passes it. */
export const PATIENCE_MS = 10 * 60_000;
/** How long no limit must be passed before a paused agent starts again. */
export const CALM_MS = 2 * 60_000;
export const NOT_CALM = 'the machine has not been calm for long enough';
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

/** Which agents start in the points left to them. */
export function plainDecider(state: RoomState): RoomChoices {
  const { free, close, bootSlots, now, calm = true, waiting } = state;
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
}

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

// By the environment of a process: what its machine settings last loaded from.
const lastLoaded = new WeakMap<NodeJS.ProcessEnv, Source>();

export interface MachineConfig {
  global: Source;
  // Why the global config cannot be loaded now.
  problem?: string;
  // None ever loaded: the defaults stand in.
  unloaded?: boolean;
}

/** The global config, or while it is broken the one that last loaded. */
export function machineConfig(env: NodeJS.ProcessEnv): MachineConfig {
  const problem = globalConfigProblem(env);
  try {
    const global = globalConfig(env);
    if (!problem) lastLoaded.set(env, global);
    return problem ? { global, problem: problem.message } : { global };
  } catch (error) {
    if (!(error instanceof RucherError)) throw error;
    const last = lastLoaded.get(env);
    return {
      global: last ?? new Map(),
      problem: error.message,
      ...(last ? {} : { unloaded: true }),
    };
  }
}

/** Absent until the machine is read. */
export function readSize(monitor: MachineMonitor): MachineSize | undefined {
  const reading = monitor.reading();
  return reading && { processors: reading.processors, memory: reading.memory.total };
}

export const SENSOR_LIMITS = 'RUCHER_SENSOR_LIMITS';

export function sensorLimits({ sensors, ignoredSensors }: MachineSettings): string {
  return JSON.stringify({ sensors, ignoredSensors });
}

// A test home has no limits of its own. A real home never takes them from its environment.
function withInheritedLimits(env: NodeJS.ProcessEnv, global: Source): Source {
  const value = env[SENSOR_LIMITS];
  if (!env.RUCHER_HOME || !value) return global;
  try {
    const given = parseConfig({ machine: JSON.parse(value) }, SENSOR_LIMITS);
    // Ignoring a sensor would cancel a limit the home gives it, under its name or its id.
    const taken = global.has('machine.sensors')
      ? []
      : ['machine.sensors', 'machine.ignoredSensors'];
    const limits = [...given].filter(([key]) => taken.includes(key));
    return new Map([...limits, ...global]);
  } catch {
    return global;
  }
}

export function roomSettings(env: NodeJS.ProcessEnv, monitor: MachineMonitor): MachineSettings {
  const size = readSize(monitor) ?? { processors: 0, memory: 0 };
  return machineSettings(withInheritedLimits(env, machineConfig(env).global), size);
}

/** What a sensor has reached with no shutdown, when that may stand for its declared limit. */
export type SurvivedBy = (
  sensor: SensorReading,
  all: readonly SensorReading[],
) => number | undefined;

/** The first sensor past a stage, with its limit in force. */
export function hotSensor(
  monitor: MachineMonitor,
  settings: MachineSettings,
  stage: MachineStage,
  survived?: SurvivedBy,
) {
  const all = monitor.reading()?.sensors ?? [];
  for (const sensor of followedSensors(all, settings.ignoredSensors)) {
    const level = sensorLevel(sensor, settings, stage, survived?.(sensor, all));
    if (!level || sensor.temperature < level.at) continue;
    const lasted = monitor.aboveFor(sensor.id, level.at);
    if (lasted >= settings[stage].seconds * 1000) return { ...sensor, most: level.most, lasted };
  }
  return undefined;
}

/** The limit the machine is past, as measured. A limit on the processors is optional. */
export function passedLimit(
  monitor: MachineMonitor,
  settings: MachineSettings,
  stage: MachineStage,
  survived?: SurvivedBy,
): PassedLimit | undefined {
  const limit: MachineLimit & { cpu?: number } = settings[stage];
  const reading = monitor.reading();
  if (!reading) return undefined;
  const { total, available } = reading.memory;
  const share = total > 0 ? (available / total) * 100 : 100;
  if (share < limit.availableMemory) {
    return { limit: 'memory', available: share, least: limit.availableMemory };
  }
  const hot = hotSensor(monitor, settings, stage, survived);
  if (hot) {
    const { name, temperature, most, lasted } = hot;
    return { limit: 'sensor', name, temperature, most, seconds: lasted / 1000 };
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
  settings: MachineSettings,
  stage: MachineStage,
  survived?: SurvivedBy,
): string | undefined {
  const passed = passedLimit(monitor, settings, stage, survived);
  if (!passed) return undefined;
  if (passed.limit === 'memory') return LOW_MEMORY;
  return passed.limit === 'sensor' ? `${passed.name} is too hot` : 'the processors are busy';
}
