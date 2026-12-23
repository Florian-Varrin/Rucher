import { formatTokens } from '../usage.ts';

export interface Compaction {
  trigger: 'manual' | 'auto';
  preTokens?: number | undefined;
  postTokens?: number | undefined;
}

/** "Compacted (manual): 180k → 25k tokens". */
export function compactedLabel({ trigger, preTokens, postTokens }: Compaction): string {
  const label = `Compacted (${trigger})`;
  if (preTokens === undefined) return label;
  const after = postTokens === undefined ? '' : ` → ${formatTokens(postTokens)}`;
  return `${label}: ${formatTokens(preTokens)}${after} tokens`;
}

export function compactionFailedLabel(error: string): string {
  return `Compaction failed: ${error}`;
}
