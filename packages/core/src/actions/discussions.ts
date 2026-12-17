import type { Agent } from '@rucher/carnet';
import type { Carnet } from '../carnet.ts';
import { statusWhenDone } from '@rucher/carnet';

// An agent with an open discussion is discussing; once the last one settles, it waits again on
// the gesture its open items call for.
export function syncDiscussionStatus(carnet: Carnet, agentId: number): Agent | undefined {
  const agent = carnet.agents.byId(agentId);
  if (!agent || agent.status === 'closed') return agent;
  const discussing = carnet.discussions.openOf(agentId).length > 0;
  if (discussing && agent.status !== 'discussing') {
    carnet.agents.moveStatus(agentId, 'discussing', agent.note);
  } else if (!discussing && agent.status === 'discussing') {
    const questions = carnet.questions.list(agent.session, agent.name, true).length > 0;
    carnet.agents.moveStatus(agentId, statusWhenDone(agent, questions), agent.note);
  } else {
    return agent;
  }
  return carnet.agents.byId(agentId);
}
