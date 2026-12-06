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

export const KIND_ABBREVIATIONS = {
  research: 'rs',
  plan: 'pl',
  implement: 'im',
  review: 'rv',
} as const;

// Brackets keep the kind apart from the agent's name even where there is no colour.
export function kindTag(kind: string): string {
  return `[${KIND_ABBREVIATIONS[kind as keyof typeof KIND_ABBREVIATIONS] ?? kind}]`;
}

export const KIND_TAG_PATTERN = /\[(?:rs|pl|im|rv)\]/;

export const KIND_LEGEND = '[rs] research · [pl] plan · [im] implement · [rv] review';

export function isAgentStatus(value: unknown): value is AgentStatus {
  return typeof value === 'string' && (AGENT_STATUSES as readonly string[]).includes(value);
}

export function isUserActionStatus(value: unknown): value is UserActionStatus {
  return typeof value === 'string' && (USER_ACTION_STATUSES as readonly string[]).includes(value);
}

export const OPEN_AGENT_STATUSES = ['running', ...USER_ACTION_STATUSES] as const;
