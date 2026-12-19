import type { Decision } from '@rucher/carnet';
import { agentCallContext, agentFence } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import { type Access, checkToolCall, scratchRoots, toolCallOf } from './guard.ts';
import { type PermissionRule, permissionRule } from './permission-rules.ts';

export const PERMISSION_USAGE = 'permission';

/** A tool call of a server runner; agent is absent for the session's main. */
export interface ServerToolCall {
  session: string;
  agent?: number | undefined;
  tool: string;
  input: unknown;
  cwd?: string | undefined;
}

export interface PermissionVerdict {
  decision: 'allow' | 'deny';
  actor: 'rule' | 'human';
  rule?: string | undefined;
  reason?: string | undefined;
  answers?: Record<string, string> | undefined;
  latencyMs: number;
}

export function journalPermission(
  carnet: Carnet,
  call: ServerToolCall,
  verdict: PermissionVerdict,
): Decision {
  const { decision, actor, latencyMs, ...rest } = verdict;
  return carnet.decisions.record(call.session, {
    agentId: call.agent ?? null,
    usage: PERMISSION_USAGE,
    level: actor === 'rule' ? 1 : 4,
    actor,
    question: { tool: call.tool, input: call.input },
    answer: { decision, ...rest },
    action: decision,
    latencyMs,
  });
}

export interface GuardVerdict {
  decision: 'deny' | 'ask';
  reason: string;
}

/**
 * The guard of a server runner, read from the agent's row on each call so a promotion moves the
 * fence at once. A deny is journaled as a rule's decision. The main's writes outside the roots
 * are the human's to allow, as in an interactive session.
 */
export function guardServerCall(
  carnet: Carnet,
  call: ServerToolCall & { cwd: string; roots: string[]; access: Access },
): GuardVerdict | undefined {
  const started = performance.now();
  const toolCall = toolCallOf(call.tool, call.input, call.cwd);
  const fence =
    call.agent === undefined
      ? {
          access: call.access,
          context: {
            label: 'the Rucher server',
            scratchRoots: scratchRoots(carnet.env),
            roots: call.roots,
          },
        }
      : agentCallContext(carnet, call.agent);
  const verdict = checkToolCall(fence.access, toolCall, fence.context);
  if (verdict.allow) return undefined;
  if (call.agent === undefined && verdict.rule === 'write-outside-roots') {
    const roots = call.roots.join(', ');
    return {
      decision: 'ask',
      reason: `Writes outside the workspace (${roots}) or to a target only the shell resolves`,
    };
  }
  journalPermission(carnet, call, {
    decision: 'deny',
    actor: 'rule',
    rule: verdict.rule,
    reason: verdict.reason,
    latencyMs: Math.round(performance.now() - started),
  });
  return { decision: 'deny', reason: verdict.reason };
}

/** The level 1 rule that allows an ask of a server runner, if any. */
export function serverPermissionRule(
  carnet: Carnet,
  call: ServerToolCall,
): PermissionRule | undefined {
  if (call.agent === undefined) return permissionRule(toolCallOf(call.tool, call.input), {});
  const agent = carnet.agents.byId(call.agent);
  if (!agent) return undefined;
  const fence = agentFence(carnet, agent);
  return permissionRule(toolCallOf(call.tool, call.input, call.cwd ?? fence.cwd), {
    worktree: agent.worktree,
    sandbox: agent.sandbox,
    reportPath: fence.reportPath,
  });
}
