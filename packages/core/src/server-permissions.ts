import type { Decision } from '@rucher/carnet';
import type { PermissionScope } from '@rucher/protocol';
import { agentCallContext, agentFence } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import {
  absolute,
  type Access,
  ALLOW,
  checkToolCall,
  deny,
  inside,
  UNKNOWN_HARNESS_DENIED,
  type ToolCall,
  type Verdict,
} from './guard.ts';
import { findHarnessDialect } from '@rucher/render';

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
  answers?: Record<string, string | string[]> | undefined;
  scope?: PermissionScope | undefined;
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
  decision: 'deny';
  reason: string;
}

// Undefined when nothing can read the harness's calls.
function neutralCall(carnet: Carnet, call: ServerToolCall): ToolCall | undefined {
  const harness =
    call.agent === undefined
      ? carnet.sessions.get(call.session)?.harness
      : carnet.agents.byId(call.agent)?.harness;
  return findHarnessDialect(harness)?.toolCall(call.tool, call.input, call.cwd);
}

// A file-tool write into the isolated space, sandbox or report of another open agent.
function otherAgentZone(
  carnet: Carnet,
  call: ServerToolCall,
  toolCall: ToolCall,
): string | undefined {
  if (toolCall.action !== 'write-file' || !toolCall.filePath) return undefined;
  const path = absolute(toolCall.filePath, call.cwd);
  for (const other of carnet.agents.list(call.session)) {
    if (other.id === call.agent) continue;
    const zone = agentFence(carnet, other).roots.find((root) => inside(path, root));
    if (zone) return `${zone} is the zone of agent ${other.name}: write there through that agent`;
  }
  return undefined;
}

function judge(
  carnet: Carnet,
  call: ServerToolCall & { fenced: boolean },
  toolCall: ToolCall,
): Verdict {
  const crossed = otherAgentZone(carnet, call, toolCall);
  if (crossed) return deny('write-other-agent', crossed);
  if (call.agent === undefined) return ALLOW;
  const fence = agentCallContext(carnet, call.agent);
  return checkToolCall(
    fence.access,
    toolCall,
    call.fenced ? { ...fence.context, roots: undefined } : fence.context,
  );
}

/**
 * The guard of a server runner, deny only: the harness's own permissions decide the rest. The
 * agent's fence is read from its row on each call so a promotion moves it at once. A fenced agent
 * leaves shell writes to the sandbox. Every deny is journaled as a rule's decision.
 */
export function guardServerCall(
  carnet: Carnet,
  call: ServerToolCall & { cwd: string; access: Access; fenced: boolean },
): GuardVerdict | undefined {
  const started = performance.now();
  const toolCall = neutralCall(carnet, call);
  const verdict = toolCall
    ? judge(carnet, call, toolCall)
    : deny('unknown-harness', UNKNOWN_HARNESS_DENIED);
  if (verdict.allow) return undefined;
  journalPermission(carnet, call, {
    decision: 'deny',
    actor: 'rule',
    rule: verdict.rule,
    reason: verdict.reason,
    latencyMs: Math.round(performance.now() - started),
  });
  return { decision: 'deny', reason: verdict.reason };
}
