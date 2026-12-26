import * as z from 'zod/v4';
import type { KindAccess } from './kinds.ts';

// How much of the machine an agent is expected to take, from light to very heavy.
export const LEVELS = [1, 2, 3, 4] as const;
export type Level = (typeof LEVELS)[number];

export const LevelSchema = z.literal(LEVELS, { error: 'a level is 1, 2, 3 or 4' });

/** The points of the machine an agent of each level takes. */
export const LEVEL_POINTS: Readonly<Record<Level, number>> = { 1: 1, 2: 2, 3: 4, 4: 8 };

/** The points an agent takes of a room: at most all of it, so any agent can start alone. */
export function levelCost(level: Level, points: number): number {
  return Math.min(LEVEL_POINTS[level], points);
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
