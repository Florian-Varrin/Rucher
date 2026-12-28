import { type Agent, agentAccess, kindWord } from '@rucher/carnet';
import type { Carnet } from '../carnet.ts';
import { copyRefusal } from '../data-home.ts';
import {
  ALLOW,
  checkToolCall,
  deny,
  builtInAccess,
  kindOfAgentType,
  type Verdict,
} from '../guard.ts';
import type { HarnessToolPayload } from '../harnesses/registry.ts';
import { launchVerdict } from '../launch.ts';
import { writePlaces } from '../notes.ts';

export function handleToolUse(carnet: Carnet, payload: HarnessToolPayload): void {
  // The turn tracks the main conversation; a subagent's context is not it.
  if (payload.agent_id) return;
  carnet.turn.start(payload.session_id);
  if (payload.effort && carnet.sessions.get(payload.session_id)) {
    carnet.sessions.recordRun(payload.session_id, { effort: payload.effort });
  }
}

// A fork runs at the main's effort and model; a cold agent at what the Agent call names.
function recordLaunchRun(carnet: Carnet, payload: HarnessToolPayload, agent: Agent): void {
  if (payload.effort) carnet.sessions.recordRun(payload.session_id, { effort: payload.effort });
  carnet.agents.recordRun(
    agent.id,
    (agent.context ?? (payload.subagent_type === 'fork' ? 'fork' : 'cold')) === 'fork'
      ? { effort: payload.effort }
      : { model: payload.launch_model, effort: payload.launch_effort },
  );
}

const WRITING_TOOLS = new Set(['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

export const WAITING_TOOL = 'AskUserQuestion';

// The turn is still running, but blocked on the human's answer.
export function handleToolStart(carnet: Carnet, payload: HarnessToolPayload): void {
  if (payload.agent_id || payload.tool_name !== WAITING_TOOL) return;
  carnet.turn.wait(payload.session_id);
}

export function subagentVerdict(
  carnet: Carnet,
  payload: HarnessToolPayload,
  scratchRoots: string[],
  names: string[] = [],
  namedUnreadable = false,
): Verdict {
  if (!payload.agent_id || !payload.tool_name) return ALLOW;
  const agent = carnet.agents.confirmSubagent(payload.session_id, payload.agent_id, names);
  if (agent && payload.effort) {
    // Only shown: failing to record it must not open the guard.
    try {
      carnet.agents.recordRun(agent.id, { effort: payload.effort });
    } catch {}
  }
  const kind = agent ? kindWord(agent) : kindOfAgentType(payload.agent_type);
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
  const refusal =
    agent && WRITING_TOOLS.has(payload.tool_name) ? copyRefusal(carnet, agent) : undefined;
  if (refusal) return deny('outside-copy', refusal);
  const places =
    agent &&
    writePlaces(carnet.workspace, agent, {
      temporaryRoots: scratchRoots,
      server: false,
      env: carnet.env,
    });
  const notes = places?.notes;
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
      isolatedSpace: agent?.isolatedSpace,
      ...places,
      scratchRoots: notes ? [...scratchRoots, notes] : scratchRoots,
      unpaired: !agent,
    },
  );
}

// The main agent's launches: the built-in Plan subagent and plan mode never stand in for a Rucher
// plan agent, and an Agent call naming a registered agent must use that kind's subagent type.
export function mainLaunchVerdict(
  carnet: Carnet,
  payload: HarnessToolPayload,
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
    const refusal = copyRefusal(carnet, named);
    if (refusal) return deny('outside-copy', refusal);
    carnet.agents.requestLaunch(payload.session_id, named.name);
    // Only shown: failing to record it must not open the guard.
    try {
      recordLaunchRun(carnet, payload, named);
    } catch {}
  }
  return verdict;
}
