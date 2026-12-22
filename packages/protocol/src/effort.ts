import * as z from 'zod/v4';

// An adapter translates these, and lists the ones a model takes in `capabilities.effort`.
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const EffortSchema = z.enum(EFFORTS);

export function isEffort(value: string | null | undefined): value is (typeof EFFORTS)[number] {
  return (EFFORTS as readonly (string | null | undefined)[]).includes(value);
}
