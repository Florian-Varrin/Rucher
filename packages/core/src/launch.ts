import { kindDefOf, type NativeLauncher, type ToolCall } from '@rucher/protocol';
import { type Agent, kindWord } from '@rucher/carnet';
import type { Verdict } from './guard.ts';

export function builtInPlanDenied({ tool, typeParameter, forkType }: NativeLauncher): string {
  return `In a Rucher session a plan agent is a Rucher fork, never the built-in Plan subagent: use /rucher:start plan (agent_start with kind plan, then ${tool} with ${typeParameter} ${forkType} and the agent name as description). For a question with no change, use /rucher:start research.`;
}

// A custom kind runs cold as the cold agent of the built-in it extends; with none, only as a fork.
function coldType(agent: Agent): string | undefined {
  return agent.role === 'orchestrator' ? undefined : kindDefOf(agent).root;
}

// The mode chosen at agent_start must be the one launched: a cold agent has its brief, not the
// conversation, and a fork has no brief.
function fitsKind(agent: Agent, call: ToolCall): boolean {
  const root = coldType(agent);
  const cold = root !== undefined && new RegExp(`(^|:)${root}$`).test(call.agentType ?? '');
  if (agent.context === 'cold') return cold;
  if (agent.context === 'fork') return !!call.fork;
  return !!call.fork || cold;
}

function expectedType(agent: Agent, { forkType }: NativeLauncher): string {
  const root = coldType(agent);
  if (agent.context === 'cold')
    return `the rucher ${root ?? kindWord(agent)} agent (it started cold)`;
  if (agent.context === 'fork' || !root) return forkType;
  return `${forkType}, or the rucher ${root} agent with --cold`;
}

export interface LaunchCall {
  // A spawn-agent or enter-plan call.
  call: ToolCall;
  launcher: NativeLauncher;
  named?: Agent | undefined;
  // A plan agent registered but not launched yet.
  pendingPlan?: Agent | undefined;
}

export function launchVerdict({ call, launcher, named, pendingPlan }: LaunchCall): Verdict {
  const { tool, typeParameter, forkType } = launcher;
  if (call.action === 'enter-plan') {
    if (!pendingPlan) return { allow: true };
    const { name } = pendingPlan;
    return {
      allow: false,
      rule: 'plan-mode',
      reason: `${name} is a Rucher plan agent waiting for its fork: launch it with ${tool}, ${typeParameter} ${forkType} and description ${name}, instead of plan mode.`,
    };
  }
  if (call.builtInPlan) {
    return { allow: false, rule: 'built-in-plan', reason: builtInPlanDenied(launcher) };
  }
  if (!named || fitsKind(named, call)) return { allow: true };
  return {
    allow: false,
    rule: 'launch-type',
    reason: `${named.name} is a Rucher ${kindWord(named)} agent: launch it with ${typeParameter} ${expectedType(named, launcher)}, not ${call.agentType ?? `no ${typeParameter}`}.`,
  };
}
