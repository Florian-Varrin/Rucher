import { type AgentRole, KIND_ABBR_PATTERN, kindDefOf, ORCHESTRATOR_ABBR } from '@rucher/protocol';
import type { AgentStatus, KindInUse } from '@rucher/carnet';

export const EMOJI: Record<Exclude<AgentStatus, 'closed'>, string> = {
  running: '⏳',
  discussing: '💬',
  answer: '❓',
  review: '👀',
  apply: '📥',
  test: '🧪',
  blocked: '🚧',
};

export const MAIN_WORKING_EMOJI = '⚙️';
export const MAIN_WAITING_EMOJI = '❓';
export const PERMISSION_EMOJI = '🔐';
export const MAIN_FAILED_EMOJI = '⚠';

export const LEGEND =
  '⚙️ main working · 🔐 permission · ⚠ turn failed · 💬 discussing · ❓ answer · 👀 review · 📥 apply · 🧪 test · 🚧 blocked · ⏳ running';

// Brackets keep the kind apart from the agent's name even where there is no colour.
export function kindTag(abbr: string): string {
  return `[${abbr}]`;
}

export const KIND_TAG_PATTERN = new RegExp(`\\[${KIND_ABBR_PATTERN}\\]`);

/** The kinds in use, once each: a custom kind brings its own tag. */
export function kindLegend(kinds: readonly KindInUse[]): string {
  const byName = new Map(kinds.map((kind) => [kind.name, kind.abbr]));
  return [...byName]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, abbr]) => `${kindTag(abbr)} ${name}`)
    .join(' · ');
}

export function agentTag(agent: { name: string; kindDef: unknown; role?: AgentRole }): string {
  return kindTag(agent.role === 'orchestrator' ? ORCHESTRATOR_ABBR : kindDefOf(agent).abbr);
}
