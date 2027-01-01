import {
  LEVEL_POINTS,
  type LevelDescription,
  LEVELS,
  machineCapacity,
  pointsWorth,
} from '@rucher/protocol';
import { RUCHER_DEFAULTS } from './defaults.ts';
import { parseConfig, type Source } from './schema.ts';

export interface MachineSize {
  processors: number;
  // Bytes.
  memory: number;
}

export interface MachineLimit {
  // °C under a sensor's own critical point.
  margin: number;
  // For how long a sensor or the processors must stay past it.
  seconds: number;
  // Percent of the memory still available.
  availableMemory: number;
}

export interface SensorOverride {
  // °C, each used as given.
  close?: number | undefined;
  brake?: number | undefined;
}

export type MachineStage = 'close' | 'brake';

export interface MachineSettings {
  // The room for agents, in points.
  points: number;
  // What the machine gives with no `machine.points`: 100 % in every share.
  computed: number;
  levels: LevelDescription[];
  // Nothing new starts while one is passed.
  close: MachineLimit & { cpu: number };
  // Agents are paused at once.
  brake: MachineLimit;
  ignoredSensors: string[];
  // By a sensor's name or id.
  sensors: Record<string, SensorOverride>;
}

const LEAST_LIMIT = 2;
const MOST_OFFERED_PERCENT = 125;

/** The real capacity of the machine, in points. */
export function computedLimit(size: MachineSize): number {
  const { cpu, memory } = machineCapacity(size);
  // A machine sold with 16 or 32 GB reports a little less.
  return Math.max(LEAST_LIMIT, Math.min(Math.floor(cpu), Math.round(memory)));
}

/** The limit `machine.points` gives: a number of points, or a share of the computed limit. */
export function pointsLimit(set: number | string | undefined, computed: number): number {
  if (typeof set !== 'string') return set ?? computed;
  return Math.max(LEAST_LIMIT, Math.floor((computed * Number.parseInt(set, 10)) / 100));
}

/** The share that gives back these points. */
export function limitPercent(points: number, computed: number): number {
  return Math.ceil((points * 100) / computed);
}

/** The highest limit offered to anyone. */
export function mostOffered(computed: number): number {
  return Math.floor((computed * MOST_OFFERED_PERCENT) / 100);
}

/** The machine in whole GiB, as told to a person. */
export function machineGibibytes({ memory }: MachineSize): number {
  return Math.round(memory / 1024 ** 3);
}

/** What these points are worth, never more than the machine has until they go over its capacity. */
export function roomWorth(points: number, size: MachineSize): ReturnType<typeof pointsWorth> {
  const worth = pointsWorth(points);
  if (points > computedLimit(size)) return worth;
  return {
    threads: Math.min(worth.threads, size.processors),
    gibibytes: Math.min(worth.gibibytes, machineGibibytes(size)),
  };
}

const DEFAULTS = parseConfig(RUCHER_DEFAULTS, 'Rucher defaults');

// The global config over the defaults: there is one machine, whatever the workspace.
function reader(global: Source) {
  return <T>(key: string) => (global.get(`machine.${key}`) ?? DEFAULTS.get(`machine.${key}`)) as T;
}

/** The levels to choose from, each in the words of this computer's config. */
export function levelDescriptions(global: Source): LevelDescription[] {
  const value = reader(global);
  return LEVELS.map((level) => ({
    level,
    description: value(`levels.${level}`),
    points: LEVEL_POINTS[level],
  }));
}

/** An emergency must be nearer than a close limit, defaults included. */
export function machineProblems(global: Source): string[] {
  const value = reader(global);
  const sensors = Object.entries(value<MachineSettings['sensors']>('sensors')).flatMap(
    ([sensor, { close, brake }]) =>
      close === undefined || brake === undefined || brake > close
        ? []
        : [wrongOrder(sensor, close, brake)],
  );
  const limits = (['margin', 'availableMemory'] as const).flatMap((name) => {
    const close = value<number>(`close.${name}`);
    const brake = value<number>(`brake.${name}`);
    const off = name === 'availableMemory' && close === 0 && brake === 0;
    return brake < close || off
      ? []
      : [`machine.brake.${name} (${brake}) must be under machine.close.${name} (${close})`];
  });
  return [...limits, ...sensors];
}

function wrongOrder(sensor: string, close: number, brake: number): string {
  return `machine.sensors.${sensor}: brake (${brake} °C) must be above close (${close} °C)`;
}

export function machineSettings(global: Source, size: MachineSize): MachineSettings {
  const value = reader(global);
  const limit = (name: 'close' | 'brake'): MachineLimit => ({
    margin: value(`${name}.margin`),
    seconds: value(`${name}.seconds`),
    availableMemory: value(`${name}.availableMemory`),
  });
  const computed = computedLimit(size);
  return {
    points: pointsLimit(value('points'), computed),
    computed,
    levels: levelDescriptions(global),
    close: { ...limit('close'), cpu: value('close.cpu') },
    brake: limit('brake'),
    ignoredSensors: value('ignoredSensors'),
    sensors: value('sensors'),
  };
}

/** The sensors the limits follow: an ignored one is named by its name or its id. */
export function followedSensors<Sensor extends { id: string; name: string }>(
  sensors: readonly Sensor[],
  ignored: readonly string[],
): Sensor[] {
  return sensors.filter(({ id, name }) => !ignored.includes(id) && !ignored.includes(name));
}

interface LimitedSensor {
  id: string;
  name: string;
  critical?: number | undefined;
}

type SensorSettings = Pick<MachineSettings, 'close' | 'brake' | 'sensors'>;

/** What the config gives a sensor: by its id, else by its name. */
export function sensorOverride(
  { id, name }: LimitedSensor,
  sensors: MachineSettings['sensors'],
): SensorOverride | undefined {
  const key = [id, name].find((one) => Object.hasOwn(sensors, one));
  return key === undefined ? undefined : sensors[key];
}

/** An override that leaves no room between close and brake, once the declared limit fills it. */
export function sensorProblem(sensor: LimitedSensor, settings: SensorSettings): string | undefined {
  const given = sensorOverride(sensor, settings.sensors);
  if (!given) return undefined;
  const [close, brake] = (['close', 'brake'] as const).map(
    (stage) =>
      given[stage] ??
      (sensor.critical === undefined ? undefined : sensor.critical - settings[stage].margin),
  );
  if (close === undefined || brake === undefined || brake > close) return undefined;
  return wrongOrder(sensor.name, close, brake);
}

export interface SensorLevel {
  // Past from this temperature on.
  at: number;
  // The limit to name.
  most: number;
}

/**
 * Where a sensor is past a stage, if it can be. `survived` is what it has reached with no
 * shutdown: it only raises an emergency the config says nothing of.
 */
export function sensorLevel(
  sensor: LimitedSensor,
  settings: SensorSettings,
  stage: MachineStage,
  survived?: number,
): SensorLevel | undefined {
  const override = sensorOverride(sensor, settings.sensors);
  const given = override?.[stage];
  const { critical } = sensor;
  const declared = critical === undefined ? undefined : critical - settings[stage].margin;
  if (given !== undefined) {
    // In doubt, the lower of the two.
    if (declared !== undefined && declared < given && sensorProblem(sensor, settings)) {
      return { at: declared, most: critical! };
    }
    return { at: given, most: given };
  }
  if (declared === undefined) return undefined;
  if (stage === 'brake' && !override && survived !== undefined) {
    const raised = Math.min(survived, SENSOR_CEILING);
    // Readings are in thousandths: strictly above what was survived.
    if (raised >= declared) return { at: raised + 0.0005, most: raised };
  }
  return { at: declared, most: critical! };
}

// How far above what a sensor survived a suggestion goes.
export const SUGGESTED_HEADROOM = 2;
// No suggestion and no learned raise goes over it.
export const SENSOR_CEILING = 105;

/** Limits to offer for a sensor past `level` with no shutdown; absent when none would help. */
export function suggestedLimits(
  level: number,
  survived: number,
  settings: Pick<MachineSettings, 'close' | 'brake'>,
): { close: number; brake: number } | undefined {
  const brake = Math.min(Math.floor(survived) + SUGGESTED_HEADROOM, SENSOR_CEILING);
  if (brake <= level) return undefined;
  return { close: brake - (settings.close.margin - settings.brake.margin), brake };
}
