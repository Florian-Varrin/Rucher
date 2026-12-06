import { KIND_ABBR_PATTERN } from '@rucher/protocol';

export const AGENT_STATUSES = [
  'running',
  'discussing',
  'answer',
  'review',
  'apply',
  'test',
  'closed',
] as const;

export type AgentStatus = (typeof AGENT_STATUSES)[number];

export const USER_ACTION_STATUSES = ['discussing', 'answer', 'review', 'apply', 'test'] as const;

export type UserActionStatus = (typeof USER_ACTION_STATUSES)[number];

export const EMOJI: Record<Exclude<AgentStatus, 'closed'>, string> = {
  running: '⏳',
  discussing: '💬',
  answer: '❓',
  review: '👀',
  apply: '📥',
  test: '🧪',
};

export const MAIN_WORKING_EMOJI = '⚙️';
export const MAIN_WAITING_EMOJI = '⏸';
export const MAIN_FAILED_EMOJI = '⚠';

export const LEGEND =
  '⚙️ main working · ⏸ waiting on you · ⚠ turn failed · 💬 discussing · ❓ answer · 👀 review · 📥 apply · 🧪 test · ⏳ running';

// Brackets keep the kind apart from the agent's name even where there is no colour.
export function kindTag(abbr: string): string {
  return `[${abbr}]`;
}

export const KIND_TAG_PATTERN = new RegExp(`\\[${KIND_ABBR_PATTERN}\\]`);

export interface KindInUse {
  name: string;
  abbr: string;
}

/** The kinds on screen, once each: a custom kind brings its own tag. */
export function kindLegend(kinds: readonly KindInUse[]): string {
  const byName = new Map(kinds.map((kind) => [kind.name, kind.abbr]));
  return [...byName]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, abbr]) => `${kindTag(abbr)} ${name}`)
    .join(' · ');
}

export function isAgentStatus(value: unknown): value is AgentStatus {
  return typeof value === 'string' && (AGENT_STATUSES as readonly string[]).includes(value);
}

export function isUserActionStatus(value: unknown): value is UserActionStatus {
  return typeof value === 'string' && (USER_ACTION_STATUSES as readonly string[]).includes(value);
}

export const OPEN_AGENT_STATUSES = ['running', ...USER_ACTION_STATUSES] as const;
