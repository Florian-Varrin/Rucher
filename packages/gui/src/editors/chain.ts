import type { WorkflowStep } from '@rucher/protocol';

/** The steps as one line: `research → plan → review then inject`. */
export function chainText(steps: readonly WorkflowStep[]): string {
  const kinds = steps.map((step) => step.kind).join(' → ');
  const last = steps.at(-1)?.then;
  return last ? `${kinds} then ${last}` : kinds;
}

export const VIA_NOTES = { promote: 'same agent', spawn: 'new cold agent' } as const;
