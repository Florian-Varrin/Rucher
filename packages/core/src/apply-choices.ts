import { type ApplyChoice, type ApplyEntry, RucherError } from '@rucher/protocol';
import { type Agent, deliverOf, skipsApply } from '@rucher/carnet';
import { NOT_TAKEN_UP } from '@rucher/render';
import { runsAgents } from './agent-runtime.ts';
import { applyTries, atWork } from './apply-tries.ts';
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

// Why the server could not take up what was sent back.
export function takeUpFailure(carnet: Carnet, agent: Agent): string | undefined {
  const why = carnet.passedUp.list(agent.session).get(`agent:${agent.id}`)?.why;
  return why?.startsWith(NOT_TAKEN_UP) ? why : undefined;
}

// Who has what was sent back: its agent, or the one resolving it in its place.
const workerOf = (carnet: Carnet, agent: Agent) =>
  resolverOf(carnet, agent.session, agent) ?? agent;

// One blocked by its environment or stopped is at work on nothing.
const goingOn = (agent: Agent) =>
  atWork(agent) && !agent.stopped && (agent.status !== 'blocked' || agent.pendingStatus !== null);

/**
 * Whether a blocked or sent back apply is being seen to, so it asks for no choice. Nobody sees to it
 * once whoever had it is stopped, closed or blocked by their environment, nor what was sent back once
 * they handed in what cannot be taken up.
 */
export function applyWorkedOn(carnet: Carnet, agent: Agent, entry: ApplyEntry): boolean {
  if (agent.status === 'closed') return false;
  if (entry.state === 'blocked') return goingOn(agent);
  if (entry.state !== 'sent-back') return false;
  const worker = workerOf(carnet, agent);
  if (atWork(worker)) return goingOn(worker);
  const handed = worker.status === 'apply' || worker.status === 'test' || worker.nothingToApply;
  if (!handed || takeUpFailure(carnet, agent)) return false;
  const sent = carnet.applies.sentBack().find(({ id }) => id === entry.id);
  if (!sent) return false;
  const since = worker === agent ? (applyTries(agent, entry.id).since ?? sent.at) : sent.at;
  return (worker.doneAt ?? '') >= since;
}

/** What `apply.resolve` takes for it now. */
export function offeredChoices(carnet: Carnet, agent: Agent, entry: ApplyEntry): ApplyChoice[] {
  const closed = agent.status === 'closed';
  const choices = applyChoices(entry, closed, applyWorkedOn(carnet, agent, entry));
  // A pause normally lifts by itself, and what was sent back goes on with it.
  const paused = entry.state === 'sent-back' && workerOf(carnet, agent).stopped?.kind === 'paused';
  return paused ? choices.filter((choice) => choice !== 'send-back') : choices;
}

/** The choices an apply waits for, the default first. */
export function applyChoices(entry: ApplyEntry, closed: boolean, workedOn = false): ApplyChoice[] {
  if (workedOn) return [];
  if (entry.state === 'sent-back') return closed ? ['cancel'] : ['send-back', 'cancel'];
  if (entry.state !== 'blocked') return [];
  if (entry.blocked!.some((block) => block.cause === 'target')) return ['retry', 'cancel'];
  return closed ? ['apply-anyway', 'cancel'] : ['send-back', 'apply-anyway', 'cancel'];
}

/** Whether its work goes into a folder the server applies: the main checkout or a destination's. */
export function appliesToMain(agent: Agent): boolean {
  const target = deliverOf(agent)?.target ?? 'main';
  return !!agent.isolatedSpace && !skipsApply(agent) && (target === 'main' || target === 'task');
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
