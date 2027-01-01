import type { Agent, Decision } from '@rucher/carnet';
import { lenientSetting } from '@rucher/config';
import type { PermissionScope } from '@rucher/protocol';
import { rucherPaths } from '@rucher/system';
import { agentCallContext, agentRoots } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import {
  absolute,
  type Access,
  ALLOW,
  checkToolCall,
  deny,
  keysCallVerdict,
  inside,
  realInside,
  realish,
  UNKNOWN_HARNESS_DENIED,
  type ToolCall,
  type Verdict,
} from './guard.ts';
import { type HeavyEntry, runRefusal } from './heavy.ts';
import { loadableWorkspace, type Workspace } from './workspace/workspace.ts';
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

// The agent's fence and the report it recorded, which may be elsewhere.
function agentZones(workspace: Workspace | undefined, agent: Agent): string[] {
  const roots = agentRoots(workspace, agent);
  return agent.reportPath ? [...roots, agent.reportPath] : roots;
}

// A file-tool write into the isolated space, sandbox or report of another open agent.
function otherAgentZone(
  carnet: Carnet,
  call: ServerToolCall,
  toolCall: ToolCall,
): string | undefined {
  if (toolCall.action !== 'write-file' || !toolCall.filePath) return undefined;
  const path = realish(absolute(toolCall.filePath, call.cwd));
  const caller = call.agent === undefined ? undefined : carnet.agents.byId(call.agent);
  const own =
    !!caller &&
    agentZones(carnet.workspace ?? undefined, caller).some((root) => realInside(path, root));
  const repos = carnet.workspace?.repos ?? [];
  for (const { agent: other, workspace } of carnet.agents.openEverywhere()) {
    if (other.id === call.agent) continue;
    const foreign = other.session !== call.session;
    // Another session takes neither the caller's own places nor a whole repo of its workspace.
    if (foreign && own) continue;
    const loaded = workspace === null ? undefined : loadableWorkspace(workspace, carnet.env);
    const space = other.isolatedSpace;
    const overRepo = foreign && !!space && repos.some((repo) => inside(repo.path, space));
    const zone = agentZones(loaded, other).find(
      (root) => !(overRepo && root === space) && realInside(path, root),
    );
    if (!zone) continue;
    const owner = `${zone} is the zone of agent ${other.name}`;
    if (!foreign) return `${owner}: write there through that agent`;
    const session = carnet.sessions.get(other.session)?.name ?? other.session;
    return `${owner} of session ${session}: ask the human to close that agent, or to make the change from that session`;
  }
  return undefined;
}

/** The commands that reserve their points in this workspace. */
export function heavyList(carnet: Pick<Carnet, 'env' | 'workspace'>): readonly HeavyEntry[] {
  const paths = rucherPaths(carnet.env);
  return (
    (lenientSetting(paths.config, carnet.workspace, 'heavy', paths.state) as
      | HeavyEntry[]
      | undefined) ?? []
  );
}

function judge(
  carnet: Carnet,
  call: ServerToolCall & { fenced: boolean; reserves?: boolean | undefined },
  toolCall: ToolCall,
): Verdict {
  if (toolCall.action === 'shell' && toolCall.command) {
    const heavy = call.reserves ? heavyList(carnet) : [];
    const refused = runRefusal(toolCall.command, heavy);
    if (refused) return deny(refused.rule, refused.reason);
  }
  const crossed = otherAgentZone(carnet, call, toolCall);
  if (crossed) return deny('write-other-agent', crossed);
  const keys = keysCallVerdict(toolCall, carnet.env);
  if (!keys.allow) return keys;
  if (call.agent === undefined) return ALLOW;
  const fence = agentCallContext(carnet, call.agent);
  return checkToolCall(
    fence.access,
    toolCall,
    call.fenced
      ? { ...fence.context, roots: undefined, env: carnet.env }
      : { ...fence.context, env: carnet.env },
  );
}

/**
 * The guard of a server runner, deny only: the harness's own permissions decide the rest. The
 * agent's fence is read from its row on each call so a promotion moves it at once. A fenced agent
 * leaves shell writes to the sandbox. Every deny is journaled as a rule's decision.
 */
export function guardServerCall(
  carnet: Carnet,
  call: ServerToolCall & {
    cwd: string;
    access: Access;
    fenced: boolean;
    // Heavy commands reserve their points: one that does not is refused.
    reserves?: boolean;
  },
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
