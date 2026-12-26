import type { Agent } from '@rucher/carnet';
import type { AgentResources } from '@rucher/render';
import type { AgentLiveResources } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import { numberSetting } from './kinds.ts';
import { runStepOf } from './workflow-steps.ts';

// Budget limits are shown, not enforced.
export function agentResources(
  carnet: Carnet,
  agent: Agent,
  live?: AgentLiveResources,
): AgentResources {
  const step = runStepOf(carnet, agent);
  const elapsedMs = carnet.now().getTime() - Date.parse(agent.startedAt);
  // The brief's own budget comes before the configured one.
  const { budget } = carnet.agents.taskBrief(agent);
  const tokenLimit = budget?.tokens ?? numberSetting(carnet, 'autonomy.budget.tokens');
  return {
    rounds:
      step?.current && step.loop ? { used: step.loop.used, rounds: step.loop.rounds } : undefined,
    elapsedMs: Number.isNaN(elapsedMs) ? undefined : Math.max(0, elapsedMs),
    timeout: budget?.timeout ?? numberSetting(carnet, 'autonomy.budget.timeout'),
    // A configured limit alone says nothing of this agent; one of its brief does.
    tokens:
      live?.tokens === undefined && budget?.tokens === undefined
        ? undefined
        : {
            ...(live?.tokens === undefined ? {} : { used: live.tokens }),
            ...(tokenLimit === undefined ? {} : { limit: tokenLimit }),
          },
    context: live?.context,
  };
}
