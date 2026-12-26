import type { Agent } from '@rucher/carnet';
import type { Carnet } from './carnet.ts';

const EVENTS = ['turn_failed', 'turn_recovered'] as const;

/** Why its turn failed, while nothing has set it going again. */
export function turnFailure(
  carnet: Carnet,
  agent: Agent,
): { cause: string; at: string } | undefined {
  if (agent.status !== 'running') return undefined;
  const last = carnet.events.lastOf(agent.id, EVENTS);
  // A status taken since, such as a hand-in, settles it.
  if (last?.type !== 'turn_failed' || last.at < (agent.statusSince ?? '')) return undefined;
  return { cause: last.note ?? '', at: last.at };
}

export function noteTurnFailed(carnet: Carnet, agent: Agent, cause: string): void {
  carnet.events.log(agent.session, {
    type: 'turn_failed',
    agent: agent.name,
    agentId: agent.id,
    note: cause,
  });
  // A mark left by an earlier failure does not pass this one up.
  carnet.passedUp.drop(agent.session, `agent:${agent.id}`);
}

export function noteTurnRecovered(carnet: Carnet, id: number): void {
  if (carnet.events.lastOf(id, EVENTS)?.type !== 'turn_failed') return;
  const agent = carnet.agents.byId(id)!;
  carnet.events.log(agent.session, { type: 'turn_recovered', agent: agent.name, agentId: id });
  carnet.passedUp.drop(agent.session, `agent:${id}`);
}
