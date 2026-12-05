import type { Carnet } from '../carnet.ts';
import { guardToolCall, kindOfAgentType } from '../guard.ts';
import { guardLaunch } from '../launch.ts';
import { repoNameFor } from '../workspace/locate.ts';
import type { HostToolPayload } from '../hosts/host.ts';
import { memoryMaxCharacters } from '../memory.ts';
import { memoryHalfLife } from '../notes.ts';
import type { HookEnv } from '../sessions.ts';
import type { TurnOptions } from '../turn.ts';

export function handleToolUse(
  carnet: Carnet,
  payload: HostToolPayload,
  env: HookEnv,
  options: TurnOptions = {},
): string | undefined {
  // session_repos and the turn track the main conversation; a subagent's context is not it.
  if (payload.agent_id) return undefined;
  if (options.trackTurn ?? true) carnet.turn.start(payload.session_id);
  const repo = repoNameFor(carnet.workspace, payload.path);
  if (!repo) return undefined;
  const session = carnet.sessions.ensure(payload.session_id, payload.cwd);
  return carnet.memory.forRepo(session, repo, {
    maxCharacters: memoryMaxCharacters(env.RUCHER_MEMORY_MAX_CHARACTERS),
    halfLifeDays: memoryHalfLife(env.RUCHER_MEMORY_HALF_LIFE_DAYS),
  });
}

export const WAITING_TOOL = 'AskUserQuestion';

// The turn is still running, but blocked on the human's answer.
export function handleToolStart(carnet: Carnet, payload: HostToolPayload): void {
  if (payload.agent_id || payload.tool_name !== WAITING_TOOL) return;
  carnet.turn.wait(payload.session_id);
}

export function guardSubagentCall(
  carnet: Carnet,
  payload: HostToolPayload,
  scratchRoots: string[],
): string | undefined {
  if (!payload.agent_id || !payload.tool_name) return undefined;
  const agent = carnet.agents.byHostAgentId(payload.session_id, payload.agent_id);
  const kind = agent?.kind ?? kindOfAgentType(payload.agent_type);
  if (!kind) return undefined;
  return guardToolCall({
    kind,
    toolName: payload.tool_name,
    filePath: payload.file_path,
    command: payload.command,
    cwd: payload.cwd,
    worktree: agent?.worktree,
    sandbox: agent?.sandbox,
    scratchRoots,
  });
}

// The main agent's launches: the built-in Plan subagent and plan mode never stand in for a Rucher
// plan agent, and an Agent call naming a registered agent must use that kind's subagent type.
export function guardMainLaunch(carnet: Carnet, payload: HostToolPayload): string | undefined {
  if (payload.agent_id || !payload.tool_name) return undefined;
  if (!carnet.sessions.get(payload.session_id)) return undefined;
  const named = carnet.agents.unpaired(payload.session_id, payload.launched_names ?? []);
  const reason = guardLaunch({
    toolName: payload.tool_name,
    subagentType: payload.subagent_type,
    named,
    pendingPlan:
      payload.tool_name === 'EnterPlanMode'
        ? carnet.agents.pendingPlan(payload.session_id)
        : undefined,
  });
  if (!reason && named && payload.tool_name !== 'EnterPlanMode') {
    carnet.agents.requestLaunch(payload.session_id, named.name);
  }
  return reason;
}
