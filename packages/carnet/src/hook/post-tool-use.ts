import type { Carnet } from '../carnet.ts';
import {
  ALLOW,
  checkToolCall,
  denyReason,
  KIND_ACCESS,
  kindOfAgentType,
  type Verdict,
} from '../guard.ts';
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

export function subagentVerdict(
  carnet: Carnet,
  payload: HostToolPayload,
  scratchRoots: string[],
): Verdict {
  if (!payload.agent_id || !payload.tool_name) return ALLOW;
  const agent = carnet.agents.byHostAgentId(payload.session_id, payload.agent_id);
  const kind = agent?.kind ?? kindOfAgentType(payload.agent_type);
  if (!kind) return ALLOW;
  return checkToolCall(
    KIND_ACCESS[kind],
    {
      tool: payload.tool_name,
      filePath: payload.file_path,
      command: payload.command,
      cwd: payload.cwd,
    },
    {
      label: `the ${kind} contract`,
      worktree: agent?.worktree,
      sandbox: agent?.sandbox,
      scratchRoots,
    },
  );
}

export function guardSubagentCall(
  carnet: Carnet,
  payload: HostToolPayload,
  scratchRoots: string[],
): string | undefined {
  return denyReason(subagentVerdict(carnet, payload, scratchRoots));
}

// The main agent's launches: the built-in Plan subagent and plan mode never stand in for a Rucher
// plan agent, and an Agent call naming a registered agent must use that kind's subagent type.
export function mainLaunchVerdict(carnet: Carnet, payload: HostToolPayload): Verdict {
  if (payload.agent_id || !payload.tool_name) return ALLOW;
  if (!carnet.sessions.get(payload.session_id)) return ALLOW;
  const named = carnet.agents.unpaired(payload.session_id, payload.launched_names ?? []);
  const planMode = payload.tool_name === 'EnterPlanMode';
  const verdict = checkToolCall(
    'main',
    { tool: payload.tool_name, subagentType: payload.subagent_type },
    {
      label: 'the main session',
      scratchRoots: [],
      launch: {
        named,
        pendingPlan: planMode ? carnet.agents.pendingPlan(payload.session_id) : undefined,
      },
    },
  );
  if (verdict.allow && named && !planMode) {
    carnet.agents.requestLaunch(payload.session_id, named.name);
  }
  return verdict;
}

export function guardMainLaunch(carnet: Carnet, payload: HostToolPayload): string | undefined {
  return denyReason(mainLaunchVerdict(carnet, payload));
}
