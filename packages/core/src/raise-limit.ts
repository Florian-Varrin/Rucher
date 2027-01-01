import {
  followedSensors,
  globalConfigPath,
  limitPercent,
  type MachineSettings,
  mostOffered,
  pointsLimit,
  sensorLevel,
} from '@rucher/config';
import type { RaiseProposal } from '@rucher/carnet';
import { RucherError } from '@rucher/protocol';
import {
  exists,
  type MachineMonitor,
  readFile,
  realPath,
  rucherPaths,
  writeFileAtomic,
} from '@rucher/system';
import { globalConfig } from './config.ts';
import type { SurvivedBy } from './room.ts';

/** How far back waits count, and for how long a refusal holds. */
export const RAISE_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** More than this much waiting for points alone calls for a higher limit. */
export const RAISE_WAITED_MS = 60 * 60_000;
export const RAISE_POINTS = 2;
/** A wait this soon after a pause or a freeze, or this shortly before one, was of use. */
export const STRAIN_BEFORE_MS = 10 * 60_000;
export const STRAIN_AFTER_MS = 2 * 60_000;

const NEAR_DEGREES = 10;
const SPARE_CPU = 0.6;
const SPARE_MEMORY = 0.3;

/** The shares in use and available, when both are far from a limit. */
export function spareLoad(monitor: MachineMonitor): { cpu: number; memory: number } | undefined {
  const reading = monitor.reading();
  if (reading?.cpu === undefined || reading.memory.total <= 0) return undefined;
  const { cpu } = reading;
  const memory = reading.memory.available / reading.memory.total;
  return cpu < SPARE_CPU && memory > SPARE_MEMORY ? { cpu, memory } : undefined;
}

/**
 * For how long, in milliseconds, a sensor has stayed near its first limit; undefined for less than
 * `machine.close.seconds`, since a processor's sensor gets there for a moment in any work.
 */
export function nearHeatFor(
  monitor: MachineMonitor,
  settings: MachineSettings,
  survived?: SurvivedBy,
): number | undefined {
  const all = monitor.reading()?.sensors ?? [];
  const lasted = followedSensors(all, settings.ignoredSensors).flatMap((sensor) => {
    const first =
      sensorLevel(sensor, settings, 'close') ??
      sensorLevel(sensor, settings, 'brake', survived?.(sensor, all));
    if (!first) return [];
    // Readings are in thousandths: 10 °C away is far enough.
    const near = first.at - NEAR_DEGREES + 0.0005;
    return sensor.temperature >= near ? [monitor.aboveFor(sensor.id, near)] : [];
  });
  const longest = Math.max(...lasted);
  return longest >= settings.close.seconds * 1000 ? longest : undefined;
}

/** The limit to offer over `from`; 100 % at most from under it. */
export function raiseTarget(from: number, computed: number): number | undefined {
  const most = from < computed ? computed : mostOffered(computed);
  const to = Math.min(from + RAISE_POINTS, most);
  return to > from ? to : undefined;
}

/** Whether an offer, of an older version, goes further than one made now. */
export function overOffered(
  { from, to }: Pick<RaiseProposal, 'from' | 'to'>,
  computed: number,
): boolean {
  return to > (raiseTarget(from, computed) ?? from);
}

/** Writes the accepted limit in the global config, the rest of it kept as it is. */
export function raisePoints(
  env: NodeJS.ProcessEnv,
  { from, to }: Pick<RaiseProposal, 'from' | 'to'>,
  computed: number,
): void {
  const set = globalConfig(env).get('machine.points') as number | string | undefined;
  const now = pointsLimit(set, computed);
  if (now !== from) {
    const percent = (points: number) => `${limitPercent(points, computed)}%`;
    throw new RucherError(
      'PENDING_GONE',
      `The maximum room is now ${percent(now)} of the machine, not ${percent(from)}: nothing was changed`,
    );
  }
  const path = globalConfigPath(rucherPaths(env).config);
  const text = exists(path) ? readFile(path) : '{}\n';
  const config = JSON.parse(text) as { machine?: Record<string, unknown> };
  config.machine = { ...config.machine };
  if (to === computed) delete config.machine.points;
  else config.machine.points = `${limitPercent(to, computed)}%`;
  const indent = /^[ \t]+(?=")/m.exec(text)?.[0] ?? 2;
  const end = text.endsWith('\n') ? '\n' : '';
  // Through a link, the file it names is written.
  writeFileAtomic(exists(path) ? realPath(path) : path, JSON.stringify(config, null, indent) + end);
}
