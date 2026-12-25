import { LEVEL_POINTS, type LevelDescription, LEVELS } from '@rucher/protocol';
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

export interface MachineSettings {
  // The room for agents, in points.
  points: number;
  levels: LevelDescription[];
  // Nothing new starts while one is passed.
  close: MachineLimit & { cpu: number };
  // Agents are paused at once.
  brake: MachineLimit;
  ignoredSensors: string[];
}

const GIB = 1024 ** 3;

// A machine sold with 16 or 32 GB reports a little less.
export function defaultPoints({ processors, memory }: MachineSize): number {
  if (processors >= 16 && memory >= 30 * GIB) return 8;
  if (processors >= 8 && memory >= 15 * GIB) return 4;
  return 2;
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
  return (['margin', 'availableMemory'] as const).flatMap((name) => {
    const close = value<number>(`close.${name}`);
    const brake = value<number>(`brake.${name}`);
    const off = name === 'availableMemory' && close === 0 && brake === 0;
    return brake < close || off
      ? []
      : [`machine.brake.${name} (${brake}) must be under machine.close.${name} (${close})`];
  });
}

export function machineSettings(global: Source, size: MachineSize): MachineSettings {
  const value = reader(global);
  const limit = (name: 'close' | 'brake'): MachineLimit => ({
    margin: value(`${name}.margin`),
    seconds: value(`${name}.seconds`),
    availableMemory: value(`${name}.availableMemory`),
  });
  return {
    points: value<number | undefined>('points') ?? defaultPoints(size),
    levels: levelDescriptions(global),
    close: { ...limit('close'), cpu: value('close.cpu') },
    brake: limit('brake'),
    ignoredSensors: value('ignoredSensors'),
  };
}

/** The sensors the limits follow: an ignored one is named by its name or its id. */
export function followedSensors<Sensor extends { id: string; name: string }>(
  sensors: readonly Sensor[],
  ignored: readonly string[],
): Sensor[] {
  return sensors.filter(({ id, name }) => !ignored.includes(id) && !ignored.includes(name));
}
