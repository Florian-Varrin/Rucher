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

/** "compacted 3 times"; null for an agent never compacted. */
export function compactionsText(count: number): string | null {
  if (count === 0) return null;
  return count === 1 ? 'compacted once' : `compacted ${count} times`;
}

export const CONTEXT_HINT = 'Context nearly full: the scope may be too wide, consider splitting it';

/** For the supervisor, on an agent still at work only. */
export function contextHint(agent: { status: string; contextWarned: boolean }): string | null {
  return agent.status === 'running' && agent.contextWarned ? CONTEXT_HINT : null;
}

export function compactionFailedLabel(error: string): string {
  return `Compaction failed: ${error}`;
}

const COMPACTION_BRIEFS: Record<string, string> = {
  implement:
    'Keep the files you changed, the decisions you made, the checks you ran and their result, and what is left.',
  review: 'Keep the findings with file:line, and what you already ruled out.',
  plan: "Keep the human's decisions and the mission.",
  orchestrator:
    "Keep the state of the steps, the human's instructions, and what waits for an answer.",
  research: 'Keep what is established, with its source, and what is left to check.',
  verify: 'Keep what is established, with its source, and what is left to check.',
};

const GENERAL_COMPACTION_BRIEF =
  'Keep what you have established, the decisions taken, and what is left.';

/** What an agent of this type keeps when its context is compacted. */
export function compactionBriefText(type: string | undefined): string {
  return (type && COMPACTION_BRIEFS[type]) || GENERAL_COMPACTION_BRIEF;
}
