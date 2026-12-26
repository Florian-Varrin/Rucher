import { type ApplyChoice, type ApplyEntry, RucherError } from '@rucher/protocol';
import type { Agent } from '@rucher/carnet';
import type { Carnet } from './carnet.ts';
import { heldBy, requireNotHeld } from './workflow-steps.ts';

const WAITING = ['queued', 'applying', 'blocked', 'sent-back'];

/** The agent's apply that has yet to reach the repo, or to be given up. */
export function waitingApply(carnet: Carnet, agentId: number): ApplyEntry | undefined {
  return carnet.applies
    .ofAgent(agentId)
    .filter((entry) => WAITING.includes(entry.state))
    .at(-1);
}

/** The choices an apply waits for, the default first. */
export function applyChoices(entry: ApplyEntry, closed: boolean): ApplyChoice[] {
  if (entry.state === 'sent-back') return closed ? ['cancel'] : ['send-back', 'cancel'];
  if (entry.state !== 'blocked') return [];
  if (entry.blocked!.some((block) => block.cause === 'target')) return ['retry', 'cancel'];
  return closed ? ['apply-anyway', 'cancel'] : ['send-back', 'apply-anyway', 'cancel'];
}

export const resolverName = (agent: string) => `apply-${agent}`;

/** The open agent that resolves another's apply in its space. */
export function resolverOf(carnet: Carnet, session: string, agent: Agent): Agent | undefined {
  const found = carnet.agents.get(session, resolverName(agent.name));
  return found && found.status !== 'closed' && found.isolatedSpace === agent.isolatedSpace
    ? found
    : undefined;
}

export function applyHeld(carnet: Carnet, session: string, agent: Agent): boolean {
  return (
    heldBy(carnet, session, agent.name) !== undefined ||
    carnet.status.agent(agent).awaiting !== null
  );
}

export function requireApplicable(carnet: Carnet, session: string, agent: Agent): void {
  requireNotHeld(carnet, session, agent.name, 'its apply');
  const review = carnet.status.agent(agent).awaiting;
  if (review !== null) {
    throw new RucherError(
      'TARGET_HELD',
      `${agent.name} waits for the triage of ${review}, so its apply is refused`,
    );
  }
}
