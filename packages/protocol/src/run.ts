import * as z from 'zod/v4';
import { type EFFORTS, EffortSchema } from './effort.ts';
import type { HarnessId } from './harness.ts';

export const HARNESS_IDS = ['claude-code', 'grok-build'] as const satisfies readonly HarnessId[];
export const DEFAULT_HARNESS = 'claude-code' satisfies HarnessId;

/** How an agent runs: `harness/model`, a harness alone, or `{ harness, model, effort }`. */
export interface RunPair {
  harness?: HarnessId | undefined;
  model?: string | undefined;
  effort?: (typeof EFFORTS)[number] | undefined;
}

function harnessOf(value: string, context: z.core.$RefinementCtx<unknown>): HarnessId | undefined {
  if ((HARNESS_IDS as readonly string[]).includes(value)) return value as HarnessId;
  context.addIssue({
    code: 'custom',
    message: `run uses a harness: ${HARNESS_IDS.join(' or ')}, not ${value}`,
  });
  return undefined;
}

export const RunPairSchema = z
  .union([
    z.string().min(1),
    z.strictObject({
      harness: z.string().min(1).optional(),
      model: z.string().min(1).optional(),
      effort: EffortSchema.optional(),
    }),
  ])
  .transform((value, context): RunPair => {
    if (typeof value === 'string') {
      const slash = value.indexOf('/');
      const harness = harnessOf(slash === -1 ? value : value.slice(0, slash), context);
      return slash === -1 ? { harness } : { harness, model: value.slice(slash + 1) };
    }
    return {
      ...(value.harness === undefined ? {} : { harness: harnessOf(value.harness, context) }),
      ...(value.model === undefined ? {} : { model: value.model }),
      ...(value.effort === undefined ? {} : { effort: value.effort }),
    };
  });
