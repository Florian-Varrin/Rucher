import type { StepAgentInput, StepResult } from './actions/agents.ts';
import type { Carnet } from './carnet.ts';
import { sandboxRemovedSuffix } from './sandbox.ts';
import { EMOJI } from './status/model.ts';

export { AGENT_STEPS, type AgentStep, type StepAgentInput } from './actions/agents.ts';

export function stepText(result: StepResult): string {
  const { agent, step } = result;
  const removed = sandboxRemovedSuffix(result.sandboxRemoved);
  switch (step) {
    case 'applying': {
      const warning = result.untriaged.length
        ? `\nwarning: review ${result.untriaged.join(', ')} not triaged yet`
        : '';
      return `⚙️ ${agent.name} applying${warning}`;
    }
    case 'committed':
      return `✅ ${agent.name} committed ${result.commit}, closed${removed}`;
    case 'dropped':
      return `${agent.name} dropped, closed${removed}`;
    default: {
      const { status } = result;
      if (status === 'closed') return `logged ${step} · ${agent.name} closed`;
      return `logged ${step} · ${EMOJI[status]} ${agent.name} ${status}`;
    }
  }
}

export function stepAgent(carnet: Carnet, session: string, input: StepAgentInput): string {
  return stepText(carnet.agents.step(session, input));
}
