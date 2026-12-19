import type { Agent } from '@rucher/carnet';
import type { AgentResources } from '@rucher/render';
import type { AgentRuntime } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import { numberSetting } from './kinds.ts';
import { runStepOf } from './workflow-steps.ts';

// Budget limits are shown, not enforced.
export function agentResources(
  carnet: Carnet,
  agent: Agent,
  runtime?: AgentRuntime,
): AgentResources {
  const step = runStepOf(carnet, agent);
  const live = runtime?.resources?.(agent.id);
  const elapsedMs = carnet.now().getTime() - Date.parse(agent.startedAt);
  const tokenLimit = numberSetting(carnet, 'autonomy.budget.tokens');
  return {
    rounds:
      step?.current && step.loop ? { used: step.loop.used, rounds: step.loop.rounds } : undefined,
    elapsedMs: Number.isNaN(elapsedMs) ? undefined : Math.max(0, elapsedMs),
    timeout: numberSetting(carnet, 'autonomy.budget.timeout'),
    tokens:
      live?.tokens === undefined
        ? undefined
        : { used: live.tokens, ...(tokenLimit === undefined ? {} : { limit: tokenLimit }) },
    context: live?.context,
  };
}
