import { kindDefOf } from '@rucher/protocol';
import { type Agent, kindWord } from '@rucher/carnet';
import type { Verdict } from './guard.ts';

export const LAUNCH_TOOLS: ReadonlySet<string> = new Set(['Agent', 'Task', 'EnterPlanMode']);

export const BUILT_IN_PLAN_DENIED =
  'In a Rucher session a plan agent is a Rucher fork, never the built-in Plan subagent: use /rucher:start plan (agent_start with kind plan, then Agent with subagent_type fork and the agent name as description). For a question with no change, use /rucher:start research.';

// A custom kind runs cold as the cold agent of the built-in it extends; with none, only as a fork.
function coldType(agent: Agent): string | undefined {
  return agent.role === 'orchestrator' ? undefined : kindDefOf(agent).root;
}

// The mode chosen at agent_start must be the one launched: a cold agent has its brief, not the
// conversation, and a fork has no brief.
function fitsKind(agent: Agent, subagentType: string | undefined): boolean {
  const type = subagentType ?? '';
  const root = coldType(agent);
  const cold = root !== undefined && new RegExp(`(^|:)${root}$`).test(type);
  if (agent.context === 'cold') return cold;
  if (agent.context === 'fork') return type === 'fork';
  return type === 'fork' || cold;
}

function expectedType(agent: Agent): string {
  const root = coldType(agent);
  if (agent.context === 'cold')
    return `the rucher ${root ?? kindWord(agent)} agent (it started cold)`;
  if (agent.context === 'fork' || !root) return 'fork';
  return `fork, or the rucher ${root} agent with --cold`;
}

export interface LaunchCall {
  toolName: string;
  subagentType?: string | undefined;
  named?: Agent | undefined;
  // A plan agent registered but not launched yet.
  pendingPlan?: Agent | undefined;
}

export function launchVerdict(call: LaunchCall): Verdict {
  if (call.toolName === 'EnterPlanMode') {
    const pending = call.pendingPlan;
    if (!pending) return { allow: true };
    return {
      allow: false,
      rule: 'plan-mode',
      reason: `${pending.name} is a Rucher plan agent waiting for its fork: launch it with Agent, subagent_type fork and description ${pending.name}, instead of plan mode.`,
    };
  }
  if (call.subagentType === 'Plan') {
    return { allow: false, rule: 'built-in-plan', reason: BUILT_IN_PLAN_DENIED };
  }
  const named = call.named;
  if (!named || fitsKind(named, call.subagentType)) return { allow: true };
  return {
    allow: false,
    rule: 'launch-type',
    reason: `${named.name} is a Rucher ${kindWord(named)} agent: launch it with subagent_type ${expectedType(named)}, not ${call.subagentType ?? 'no subagent_type'}.`,
  };
}
