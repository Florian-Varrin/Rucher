export const AGENT_STATUSES = [
  'running',
  'discussing',
  'answer',
  'review',
  'apply',
  'test',
  'blocked',
  'closed',
] as const;

export type AgentStatus = (typeof AGENT_STATUSES)[number];

export const USER_ACTION_STATUSES = [
  'discussing',
  'answer',
  'review',
  'apply',
  'test',
  'blocked',
] as const;

export type UserActionStatus = (typeof USER_ACTION_STATUSES)[number];

export function isAgentStatus(value: unknown): value is AgentStatus {
  return typeof value === 'string' && (AGENT_STATUSES as readonly string[]).includes(value);
}

export function isUserActionStatus(value: unknown): value is UserActionStatus {
  return typeof value === 'string' && (USER_ACTION_STATUSES as readonly string[]).includes(value);
}

export interface KindInUse {
  name: string;
  abbr: string;
}

export const OPEN_AGENT_STATUSES = ['running', ...USER_ACTION_STATUSES] as const;
