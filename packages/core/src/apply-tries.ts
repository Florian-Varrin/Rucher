// What Rucher does by itself with a blocked apply, and what it already did.

import type { Agent } from '@rucher/carnet';
import type { ApplyEntry } from '@rucher/protocol';
import { runsAgents } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import { gestureSetting } from './gestures.ts';

const SEND_BACKS = 2;
const CHECK_RUNS = 2;
export const REFUSED_RETRIES = 5;
export const STUCK_RETRIES = 5;

export interface ApplyTries {
  // What had stopped it each time it went back to its agent.
  sent: string[];
  // Tries of an apply its repo refused.
  retries?: number | undefined;
  // Runs of a check again after a stop.
  checks?: number | undefined;
  // Why the last move failed, the tries of it since, and whether one is due.
  stuck?: string | undefined;
  stuckRetries?: number | undefined;
  retry?: boolean | undefined;
  // When it blocked, if its agent took it back: a hand-in from then on answers it.
  since?: string | undefined;
}

type Kept = Record<string, ApplyTries>;

const keptOf = (agent: Agent) => (agent.providerData?.applyTries ?? {}) as Kept;

export const applyTries = (agent: Agent, id: number): ApplyTries =>
  keptOf(agent)[id] ?? { sent: [] };

export function keepTries(
  carnet: Carnet,
  agentId: number,
  id: number,
  patch: Partial<ApplyTries>,
): void {
  const agent = carnet.agents.byId(agentId)!;
  const tries = { ...applyTries(agent, id), ...patch };
  carnet.agents.setProviderData(agentId, {
    ...agent.providerData,
    applyTries: { ...keptOf(agent), [id]: tries },
  });
}

/** Forgets a failed move, once one went through or the apply blocked anew. */
export function unstick(carnet: Carnet, agentId: number, id: number): void {
  const { stuck, stuckRetries } = applyTries(carnet.agents.byId(agentId)!, id);
  if (stuck === undefined && stuckRetries === undefined) return;
  keepTries(carnet, agentId, id, {
    stuck: undefined,
    stuckRetries: undefined,
    retry: undefined,
  });
}

/** Set to work, whatever did it: talking an item over is not work on the apply. */
export const atWork = ({ status, pendingStatus }: Agent) =>
  pendingStatus !== null || ['running', 'answer', 'blocked'].includes(status);

/** A check a stop of the server cut: its changes are written and nothing judged them. */
export const checkCut = (carnet: Carnet, { id, repos }: ApplyEntry) =>
  repos.some(({ repo }) => carnet.applies.providerData(id, repo)?.cut === true);

export type ServerMove = 'send-back' | 'check' | 'take-out';

/** What the server is about to do with a blocked apply, with no one asked. */
export function serverMove(
  carnet: Carnet,
  session: string,
  agent: Agent,
  entry: ApplyEntry,
  retry = false,
): ServerMove | undefined {
  if (entry.state !== 'blocked' || !runsAgents(carnet, session)) return undefined;
  const tries = applyTries(agent, entry.id);
  if (tries.stuck !== undefined && !retry) return undefined;
  // Nothing moves over a lock no operation is left to free.
  const left = carnet.applies.locks().filter((lock) => lock.left);
  if (entry.repos.some(({ repo }) => left.some((lock) => lock.repo === repo))) return undefined;
  const causes = entry.blocked!.map(({ cause }) => cause);
  if (agent.status === 'closed') return causes.includes('check') ? 'take-out' : undefined;
  if (checkCut(carnet, entry)) return (tries.checks ?? 0) < CHECK_RUNS ? 'check' : undefined;
  if (causes.includes('target') || tries.sent.length >= SEND_BACKS) return undefined;
  if (agent.status !== 'apply' || agent.pendingStatus) return undefined;
  if (agent.job !== null && carnet.steps.held(session, agent.job)) return undefined;
  const { value, chosen } = gestureSetting(carnet, 'send_back');
  return value === 'human' && chosen ? undefined : 'send-back';
}
