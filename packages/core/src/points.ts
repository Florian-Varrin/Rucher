import { type Level, LEVEL_POINTS, LEVELS } from '@rucher/protocol';
import { MACHINE_INTERVAL_MS } from '@rucher/system';

const POINT_THREADS = 2;
const POINT_MEMORY = 4 * 1024 ** 3;
const STEPS = LEVELS.map((level) => LEVEL_POINTS[level]);

export const RISE_MS = 30_000;
export const FALL_MS = 2 * 60_000;
export const COMMAND_POINTS = 4;
// Nothing is known of a longer gap between readings, such as a machine asleep.
const READING_GAP_MS = MACHINE_INTERVAL_MS * 3;

export interface Usage {
  // Processors kept busy, 1 being one; absent when not measured yet.
  cpu?: number | undefined;
  // Bytes.
  memory: number;
}

/** What a use of the machine is worth in points, by processor and by memory. */
export function usedPoints({ cpu = 0, memory }: Usage): { cpu: number; memory: number } {
  return { cpu: cpu / POINT_THREADS, memory: memory / POINT_MEMORY };
}

/** Whether what lasted until `readAt` can be counted on to `now`. */
export function followsOn(readAt: number, now: number): boolean {
  return now >= readAt && now - readAt <= READING_GAP_MS;
}

/** Why points last changed: what a rise is for, else why they are lower or higher than usual. */
export type PointsCause =
  | 'cpu'
  | 'memory'
  | 'calm'
  // Down to 1 for its heavy command.
  | 'command'
  // It kept what it held before the machine paused it.
  | 'paused';

// Times are milliseconds since the epoch.
export interface AgentPoints {
  points: number;
  // Those it started with.
  start: number;
  // Absent until a change.
  why?: PointsCause | undefined;
  // When it was last measured, or got these points.
  readAt: number;
  aboveSince?: number | undefined;
  underSince?: number | undefined;
}

/** The points an agent starts with; `paused` is what it held when the machine paused it. */
export function startPoints(level: Level, now: number, paused = 0): AgentPoints {
  const own = LEVEL_POINTS[level];
  const points = Math.max(own, paused);
  return { points, start: points, readAt: now, ...(points > own ? { why: 'paused' } : {}) };
}

/** The points an agent keeps from the moment it asks for a heavy command. */
export function pointsOnCommand(held: AgentPoints, now: number): AgentPoints {
  const points = STEPS[0]!;
  const { start, why } = held;
  return { points, start, why: held.points === points ? why : 'command', readAt: now };
}

export interface AgentReading {
  now: number;
  level: Level;
  // Without its heavy commands; absent when it cannot be measured.
  usage: Usage | undefined;
  // One of its heavy commands waits or runs.
  commanding: boolean;
}

/** The points of a running agent after a reading: at most one step up or down. */
export function followPoints(held: AgentPoints, reading: AgentReading): AgentPoints {
  const { now, level, usage, commanding } = reading;
  const lasting = followsOn(held.readAt, now);
  if (usage?.cpu === undefined) {
    // One missed reading says nothing.
    return lasting || commanding ? held : startPoints(level, now);
  }
  const { cpu, memory } = usedPoints(usage);
  const used = Math.max(cpu, memory);
  const higher = STEPS.find((step) => step > held.points);
  const lower = STEPS.findLast((step) => step < held.points);
  const since = (was: number | undefined) => (lasting ? (was ?? now) : now);
  const above = higher !== undefined && used > held.points ? since(held.aboveSince) : undefined;
  const under = lower !== undefined && used <= lower ? since(held.underSince) : undefined;
  if (above !== undefined && now - above >= RISE_MS) {
    const why = cpu >= memory ? 'cpu' : 'memory';
    return followPoints({ points: higher!, start: held.start, why, readAt: now }, reading);
  }
  if (under !== undefined && now - under >= FALL_MS) {
    const { start } = held;
    return followPoints({ points: lower!, start, why: 'calm', readAt: now }, reading);
  }
  return { ...held, readAt: now, aboveSince: above, underSince: under };
}
