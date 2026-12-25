import * as z from 'zod/v4';

const COUNT_UNITS: Record<string, number> = { k: 1e3, m: 1e6 };
const DURATION_UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };

const COUNT = 'a number, or a count like 80k or 2M';
const DURATION = 'seconds, or a duration like 30m, 4h or 2d';

export const CountSchema = z.union(
  [
    z.number().int().nonnegative(),
    z
      .string()
      .regex(/^\d+(\.\d+)?[kKmM]$/, COUNT)
      .transform((value) =>
        Math.round(Number(value.slice(0, -1)) * (COUNT_UNITS[value.at(-1)!.toLowerCase()] ?? 1)),
      ),
  ],
  { error: COUNT },
);

/** Seconds. */
export const DurationSchema = z.union(
  [
    z.number().int().nonnegative(),
    z
      .string()
      .regex(/^\d+[smhd]$/, DURATION)
      .transform((value) => Number(value.slice(0, -1)) * (DURATION_UNITS[value.at(-1)!] ?? 1)),
  ],
  { error: DURATION },
);
