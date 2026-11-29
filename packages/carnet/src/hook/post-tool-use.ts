import type { Carnet } from '../carnet.ts';
import { repoNameFor } from '../workspace/locate.ts';
import type { HostToolPayload } from '../hosts/host.ts';
import { memoryMaxCharacters } from '../memory.ts';
import { memoryHalfLife } from '../notes.ts';
import type { HookEnv } from '../sessions.ts';

export function handleToolUse(
  carnet: Carnet,
  payload: HostToolPayload,
  env: HookEnv,
): string | undefined {
  // session_repos and the turn track the main conversation; a subagent's context is not it.
  if (payload.agent_id) return undefined;
  carnet.turn.start(payload.session_id);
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
