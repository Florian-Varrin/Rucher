import type { StepAgentInput } from './actions/agents.ts';
import type { Carnet } from './carnet.ts';
import { stepText } from '@rucher/render';

export { AGENT_STEPS, type AgentStep, type StepAgentInput } from './actions/agents.ts';

export function stepAgent(carnet: Carnet, session: string, input: StepAgentInput): string {
  return stepText(carnet.agents.step(session, input));
}
