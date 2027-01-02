import * as z from 'zod/v4';
import type { KindAccess } from './kinds.ts';

// How much of the machine an agent is expected to take, from light to very heavy.
export const LEVELS = [1, 2, 3, 4] as const;
export type Level = (typeof LEVELS)[number];

export const LEVEL_WORDS: Readonly<Record<Level, string>> = {
  1: 'light',
  2: 'medium',
  3: 'heavy',
  4: 'very heavy',
};

export const LevelSchema = z.literal(LEVELS, { error: 'a level is 1, 2, 3 or 4' });

export const LOAD_WORDS = LEVELS.map((level) => LEVEL_WORDS[level]);
export const LOAD_ERROR = 'a load is light, medium, heavy or very heavy';
export const LOAD_TWICE = 'load and level say the same thing: give only load';

/** A load as written: its word, or the number of its level, which a JSON schema leaves out. */
export const LoadSchema = z.preprocess(
  (load) => (LEVELS.includes(load as Level) ? LEVEL_WORDS[load as Level] : load),
  z
    .enum(LOAD_WORDS, { error: LOAD_ERROR })
    .transform((word): Level => LEVELS.find((level) => LEVEL_WORDS[level] === word)!),
);

/** The points of the machine an agent of each level starts with. */
export const LEVEL_POINTS: Readonly<Record<Level, number>> = { 1: 1, 2: 2, 3: 4, 4: 8 };

/** The word that marks a number of points as a big one. */
export function pointsWord(points: number): string | undefined {
  const level = ([4, 3] as const).find((one) => points >= LEVEL_POINTS[one]);
  return level && LEVEL_WORDS[level];
}

const POINT_THREADS = 2;
const POINT_MEMORY = 4 * 1024 ** 3;

/** What so many processor threads and bytes of memory are worth in points. */
export function machineCapacity({ processors, memory }: { processors: number; memory: number }): {
  cpu: number;
  memory: number;
} {
  return { cpu: processors / POINT_THREADS, memory: memory / POINT_MEMORY };
}

/** What so many points are worth in processor threads and GiB of memory. */
export function pointsWorth(points: number): { threads: number; gibibytes: number } {
  return { threads: points * POINT_THREADS, gibibytes: (points * POINT_MEMORY) / 1024 ** 3 };
}

/** The level of an agent nothing else gives one: its kind's, else more when it may change code. */
export function defaultLevel(access: readonly KindAccess[], kindLevel?: Level): Level {
  return kindLevel ?? (access.includes('isolated') ? 2 : 1);
}

export const LevelDescriptionSchema = z.object({
  level: LevelSchema,
  description: z.string(),
  points: z.number().int().positive(),
});
export type LevelDescription = z.infer<typeof LevelDescriptionSchema>;
