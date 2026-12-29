import { type ApplyChoice, type ApplyEntry, RucherError } from '@rucher/protocol';
import { type Agent, deliverOf, skipsApply } from '@rucher/carnet';
import { runsAgents } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import { heldBy, requireNotHeld } from './chain-steps.ts';

const WAITING = ['queued', 'applying', 'blocked', 'sent-back'];

/** The agent's apply that has yet to reach the repo, or to be given up. */
export function waitingApply(carnet: Carnet, agentId: number): ApplyEntry | undefined {
  return carnet.applies
    .ofAgent(agentId)
    .filter((entry) => WAITING.includes(entry.state))
    .at(-1);
}

/** Files of applies taken back that a committed one was made on top of, and none brought again. */
export function filesLeftOut(carnet: Carnet, agentId: number): string[] {
  const applies = carnet.applies.ofAgent(agentId);
  const committed = applies
    .filter((entry) => entry.state === 'committed')
    .flatMap(({ id, repos }) =>
      repos.map(
        ({ repo }) =>
          carnet.applies.providerData(id, repo) as
            | { rests?: number[]; brought?: number[] }
            | undefined,
      ),
    );
  const rested = new Set(committed.flatMap((data) => data?.rests ?? []));
  for (const id of committed.flatMap((data) => data?.brought ?? [])) rested.delete(id);
  return [
    ...new Set(
      applies
        .filter((entry) => entry.state === 'unapplied' && rested.has(entry.id))
        .flatMap(({ repos }) => repos.flatMap(({ files }) => files ?? [])),
    ),
  ];
}

/** The applies the agent's space, or one of its applies not taken back, was made on top of. */
export function madeOnTopOf(carnet: Carnet, agent: Agent): Set<number> {
  interface Held {
    holds?: number[];
    spaces?: Held[];
  }
  const data = (agent.providerData ?? {}) as Held;
  const found = new Set([data, ...(data.spaces ?? [])].flatMap(({ holds }) => holds ?? []));
  for (const { id, state, repos } of carnet.applies.ofAgent(agent.id)) {
    if (state === 'unapplied' || state === 'cancelled') continue;
    for (const { repo } of repos) {
      const kept = carnet.applies.providerData(id, repo) as
        | { rests?: number[]; stack?: number[] }
        | undefined;
      for (const under of [...(kept?.rests ?? []), ...(kept?.stack ?? [])]) found.add(under);
    }
  }
  return found;
}

/** The choices an apply waits for, the default first. */
export function applyChoices(entry: ApplyEntry, closed: boolean, atWork = false): ApplyChoice[] {
  if (atWork && entry.state === 'blocked') return [];
  if (entry.state === 'sent-back') return closed ? ['cancel'] : ['send-back', 'cancel'];
  if (entry.state !== 'blocked') return [];
  if (entry.blocked!.some((block) => block.cause === 'target')) return ['retry', 'cancel'];
  return closed ? ['apply-anyway', 'cancel'] : ['send-back', 'apply-anyway', 'cancel'];
}

/** Whether its work goes into the main checkout, which is what the server applies. */
export function appliesToMain(agent: Agent): boolean {
  const target = deliverOf(agent)?.target ?? 'main';
  return !!agent.isolatedSpace && !skipsApply(agent) && target === 'main';
}

/** Whether the server carries the gesture out itself, with no turn of the session. */
export function serverTakes(
  carnet: Carnet,
  session: string,
  agent: Agent,
  gesture: 'apply' | 'commit',
): boolean {
  if (!runsAgents(carnet, session)) return false;
  if (gesture === 'apply') return appliesToMain(agent);
  return carnet.applies.ofAgent(agent.id).some((entry) => entry.state === 'applied');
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
