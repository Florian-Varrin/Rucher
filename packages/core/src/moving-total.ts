import type { MachineSize, MachineStage } from '@rucher/config';
import { followsOn, type Usage, usedPoints } from './points.ts';

export const LEAST_TOTAL = 2;
export const HEAT_POINTS = 2;
export const OTHERS_MS = 60_000;
export const REGAIN_MS = 3 * 60_000;

/** Why the total is under its limit. */
export interface TotalReasons {
  heat?: boolean;
  // Programs outside Rucher, by what they take the most points of.
  others?: 'cpu' | 'memory';
}

// Times are milliseconds since the epoch.
export interface MovingTotal {
  limit: number;
  // The most the programs outside Rucher leave; under the limit, `short` says of what.
  ceiling: number;
  short?: 'cpu' | 'memory' | undefined;
  // Under the ceiling only because of heat.
  total: number;
  reasons: TotalReasons;
  // The heat limits passed at the last reading.
  hot: readonly MachineStage[];
  readAt: number;
  // When the programs outside Rucher were last measured.
  measuredAt?: number | undefined;
  // Since when they leave less than the ceiling, and the most they left since.
  pressed?: { since: number; most: number } | undefined;
  calmSince?: number | undefined;
}

export interface TotalReading {
  now: number;
  // `machine.points`.
  limit: number;
  size: MachineSize;
  // Programs outside Rucher; absent, or without processor, when they cannot be measured.
  others: Usage | undefined;
  // The heat limits passed now.
  hot: readonly MachineStage[];
}

export function startTotal(limit: number, now: number): MovingTotal {
  return { limit, ceiling: limit, total: limit, reasons: {}, hot: [], readAt: now };
}

// Whole points only: the little that always runs beside Rucher takes none.
function leftByOthers({ size, limit }: TotalReading, others: Usage, short: MovingTotal['short']) {
  const whole = usedPoints({ cpu: size.processors, memory: size.memory });
  const taken = usedPoints(others);
  const left = (by: 'cpu' | 'memory') =>
    Math.max(Math.floor(whole[by]), limit) - Math.floor(taken[by]);
  // As short of both, what was named stays.
  const gap = left('memory') - left('cpu');
  const by = gap < 0 || (gap === 0 && short === 'memory') ? 'memory' : 'cpu';
  return { by, points: Math.max(Math.min(LEAST_TOTAL, limit), Math.min(limit, left(by))) } as const;
}

/** The total after a reading: down on heat or on lasting use by others, back a point at a time. */
export function followTotal(was: MovingTotal, reading: TotalReading): MovingTotal {
  const { now, limit, others, hot } = reading;
  const kept = (points: number) => (points < was.limit ? Math.min(points, limit) : limit);
  let ceiling = kept(was.ceiling);
  let total = kept(was.total);
  let { short, pressed, calmSince } = was;

  const crossed = hot.filter((stage) => !was.hot.includes(stage)).length;
  if (crossed > 0) {
    total = Math.max(Math.min(LEAST_TOTAL, limit), total - HEAT_POINTS * crossed);
  }

  // Unknown, the others are taken to hold what they held.
  const left = others?.cpu === undefined ? undefined : leftByOthers(reading, others, short);
  const measuredAt = left ? now : was.measuredAt;
  const known = was.measuredAt ?? was.readAt;
  if (left) {
    const before = followsOn(known, now) ? pressed : undefined;
    pressed =
      left.points < ceiling
        ? { since: before?.since ?? now, most: Math.max(before?.most ?? 0, left.points) }
        : undefined;
    if (pressed && now - pressed.since >= OTHERS_MS) {
      ceiling = Math.min(ceiling, pressed.most);
      total = Math.min(total, ceiling);
      short = left.by;
      pressed = left.points < ceiling ? { since: now, most: left.points } : undefined;
    }
  }

  // What heat took comes back on any calm, what the others took only on a measured one.
  const byHeat = total < ceiling;
  if (hot.length > 0 || (left && left.points <= total)) calmSince = undefined;
  else if (left || byHeat) {
    calmSince = (followsOn(byHeat ? was.readAt : known, now) ? calmSince : undefined) ?? now;
    if (now - calmSince >= REGAIN_MS) {
      total += 1;
      ceiling = Math.max(ceiling, total);
      calmSince = now;
    }
  }

  if (left?.points === ceiling) short = left.by;

  const reasons: TotalReasons = {
    ...(total < ceiling || (total < limit && hot.length > 0) ? { heat: true } : {}),
    ...(ceiling < limit && short ? { others: short } : {}),
  };
  return {
    limit,
    ceiling,
    short,
    total,
    reasons,
    hot,
    readAt: now,
    measuredAt,
    pressed,
    calmSince,
  };
}
