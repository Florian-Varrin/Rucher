import * as z from 'zod/v4';
import type { BackendId } from './backend.ts';

export const BACKEND_IDS = ['claude', 'cursor'] as const satisfies readonly BackendId[];

/** Where an agent runs: `backend/model`, a backend alone, or `{ backend, model }`. */
export interface RunPair {
  backend?: BackendId | undefined;
  model?: string | undefined;
}

function backendOf(value: string, context: z.core.$RefinementCtx<unknown>): BackendId | undefined {
  if ((BACKEND_IDS as readonly string[]).includes(value)) return value as BackendId;
  context.addIssue({
    code: 'custom',
    message: `run uses a backend: ${BACKEND_IDS.join(' or ')}, not ${value}`,
  });
  return undefined;
}

export const RunPairSchema = z
  .union([
    z.string().min(1),
    z.strictObject({ backend: z.string().min(1).optional(), model: z.string().min(1).optional() }),
  ])
  .transform((value, context): RunPair => {
    if (typeof value === 'string') {
      const slash = value.indexOf('/');
      const backend = backendOf(slash === -1 ? value : value.slice(0, slash), context);
      return slash === -1 ? { backend } : { backend, model: value.slice(slash + 1) };
    }
    return {
      ...(value.backend === undefined ? {} : { backend: backendOf(value.backend, context) }),
      ...(value.model === undefined ? {} : { model: value.model }),
    };
  });
