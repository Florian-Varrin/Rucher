import {
  AGENT_STATUSES,
  type AgentStatus,
  OPEN_AGENT_STATUSES,
  USER_ACTION_STATUSES,
  type UserActionStatus,
} from '@rucher/protocol';

export {
  AGENT_STATUSES,
  type AgentStatus,
  OPEN_AGENT_STATUSES,
  USER_ACTION_STATUSES,
  type UserActionStatus,
};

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
