import type { Agent, AgentKind } from './agents.ts';

export const LAUNCH_TOOLS: ReadonlySet<string> = new Set(['Agent', 'Task', 'EnterPlanMode']);

export const BUILT_IN_PLAN_DENIED =
  'In a Rucher session a plan agent is a Rucher fork, never the built-in Plan subagent: use /rucher:start:plan (agent_start with kind plan, then Agent with subagent_type fork and the agent name as description). For a question with no change, use /rucher:start:research.';

const EXPECTED_TYPES: Readonly<Record<AgentKind, string>> = {
  research: 'fork, or the rucher research agent with --cold',
  plan: 'fork',
  implement: 'fork',
  review: 'the rucher review agent',
};

function fitsKind(kind: AgentKind, subagentType: string | undefined): boolean {
  const type = subagentType ?? '';
  if (kind === 'plan' || kind === 'implement') return type === 'fork';
  if (kind === 'research') return type === 'fork' || /(^|:)research$/.test(type);
  return /(^|:)review$/.test(type);
}

export interface LaunchCall {
  toolName: string;
  subagentType?: string | undefined;
  named?: Agent | undefined;
  // A plan agent registered but not launched yet.
  pendingPlan?: Agent | undefined;
}

export function guardLaunch(call: LaunchCall): string | undefined {
  if (call.toolName === 'EnterPlanMode') {
    const pending = call.pendingPlan;
    if (!pending) return undefined;
    return `${pending.name} is a Rucher plan agent waiting for its fork: launch it with Agent, subagent_type fork and description ${pending.name}, instead of plan mode.`;
  }
  if (call.subagentType === 'Plan') return BUILT_IN_PLAN_DENIED;
  const named = call.named;
  if (!named || fitsKind(named.kind, call.subagentType)) return undefined;
  return `${named.name} is a Rucher ${named.kind} agent: launch it with subagent_type ${EXPECTED_TYPES[named.kind]}, not ${call.subagentType ?? 'no subagent_type'}.`;
}
