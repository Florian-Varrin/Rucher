import { agentAccess } from '../agents.ts';
import type { Carnet } from '../carnet.ts';
import {
  ALLOW,
  checkToolCall,
  deny,
  builtInAccess,
  kindOfAgentType,
  type Verdict,
} from '../guard.ts';
import type { HostToolPayload } from '../hosts/host.ts';
import { launchVerdict } from '../launch.ts';
import type { TurnOptions } from '../turn.ts';

export function handleToolUse(
  carnet: Carnet,
  payload: HostToolPayload,
  options: TurnOptions = {},
): void {
  // The turn tracks the main conversation; a subagent's context is not it.
  if (payload.agent_id) return;
  if (options.trackTurn ?? true) carnet.turn.start(payload.session_id);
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
  names: string[] = [],
  namedUnreadable = false,
): Verdict {
  if (!payload.agent_id || !payload.tool_name) return ALLOW;
  const agent = carnet.agents.confirmSubagent(payload.session_id, payload.agent_id, names);
  const kind = agent?.kind ?? kindOfAgentType(payload.agent_type);
  // A hook error opens the guard, so an unreadable snapshot closes writes instead of throwing.
  let access;
  try {
    access = agent ? agentAccess(agent) : kind && builtInAccess(kind);
  } catch {
    return deny(
      'write-read-only',
      `${agent?.name} has no readable kind definition, so writes stay closed.`,
    );
  }
  // No row and no cold kind. Only a fork, and only when the workspace named by RUCHER_WS or
  // --ws cannot be opened: a helper, or a recorded session whose own file broke, stays untouched.
  if (!kind || !access) {
    if (namedUnreadable && payload.agent_type === 'fork') {
      return deny(
        'write-read-only',
        'The named workspace cannot be opened, so writes stay closed.',
      );
    }
    return ALLOW;
  }
  return checkToolCall(
    access,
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
      unpaired: !agent,
    },
  );
}

// The main agent's launches: the built-in Plan subagent and plan mode never stand in for a Rucher
// plan agent, and an Agent call naming a registered agent must use that kind's subagent type.
export function mainLaunchVerdict(
  carnet: Carnet,
  payload: HostToolPayload,
  namedUnreadable = false,
): Verdict {
  if (payload.agent_id || !payload.tool_name) return ALLOW;
  if (!carnet.sessions.get(payload.session_id)) {
    if (!namedUnreadable) return ALLOW;
    // The session was never recorded, so a waiting plan cannot be seen. Plan launches stay closed.
    if (payload.tool_name === 'EnterPlanMode') {
      return deny('plan-mode', 'The named workspace cannot be opened, so plan mode stays closed.');
    }
    return launchVerdict({
      toolName: payload.tool_name,
      subagentType: payload.subagent_type,
    });
  }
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
