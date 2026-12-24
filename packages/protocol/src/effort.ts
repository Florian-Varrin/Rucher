import * as z from 'zod/v4';

// An adapter translates these, and lists the ones a model takes in `capabilities.effort`.
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export const EffortSchema = z.enum(EFFORTS);

/** The catalogue's entry for a model, by its name or the id an alias stands for, dated or not. */
export function modelNamed<T extends { id: string; resolved?: string }>(
  models: readonly T[],
  name: string,
): T | undefined {
  // A context variant, like `[1m]`, is the same model.
  const plain = name.replace(/\[[^\]]*\]$/, '');
  return (
    models.find((model) => model.id === name) ??
    models.find((model) => model.id === plain || model.resolved === plain) ??
    models.find((model) => model.resolved?.replace(/-\d{8}$/, '') === plain)
  );
}

export function isEffort(value: string | null | undefined): value is (typeof EFFORTS)[number] {
  return (EFFORTS as readonly (string | null | undefined)[]).includes(value);
}
