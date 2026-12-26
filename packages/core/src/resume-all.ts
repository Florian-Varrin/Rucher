import type { Agent, Session } from '@rucher/carnet';
import { exists } from '@rucher/system';
import { agentFence, runsAgents } from './agent-runtime.ts';
import type { Carnet } from './carnet.ts';
import { beforeCopy, copyRefusal } from './data-home.ts';
import type { CarnetStore } from './store.ts';

/** The cause of an agent stopped on purpose, by the close of its session. */
export const SESSION_CLOSED_CAUSE = 'session closed';

export const ARCHIVED_REASON = 'its session is archived';
export const SESSION_CLOSED_REASON = 'its session was closed';

export interface ResumeAll {
  take: Agent[];
  // The other agents down, counted by why they are left out.
  leftOut: { reason: string; count: number }[];
}

function leftOutReason(carnet: Carnet, session: Session, agent: Agent): string | undefined {
  if (session.archivedAt) return ARCHIVED_REASON;
  if (!runsAgents(carnet, session.id)) return 'its session runs in a terminal: resume it there';
  if (agent.stopped?.cause === SESSION_CLOSED_CAUSE) return SESSION_CLOSED_REASON;
  const copied = beforeCopy(carnet, session.createdAt, agent.startedAt);
  if (copied) return copied;
  if (copyRefusal(carnet, agent)) return 'it works outside this copy of the data';
  if (!exists(agentFence(carnet, agent).cwd)) return 'its folder is gone';
  return undefined;
}

/** Why resume all would no longer start an agent it counted; one that runs again is let through. */
export function resumeRefusal(carnet: Carnet, id: number): string | undefined {
  const agent = carnet.agents.byId(id);
  if (!agent) return 'it is closed';
  const session = carnet.sessions.require(agent.session);
  if (session.archivedAt) return ARCHIVED_REASON;
  if (agent.status === 'closed') return 'it is closed';
  if (!agent.stopped) return undefined;
  if (agent.stopped.kind !== 'down') return 'it is paused';
  return leftOutReason(carnet, session, agent);
}

/** What resuming all would start, in one session or in every one. */
export function resumeAll(store: CarnetStore, session?: string): ResumeAll {
  const take: Agent[] = [];
  const counts = new Map<string, number>();
  for (const agent of store.workspace(null).agents.atWork()) {
    if (agent.stopped?.kind !== 'down') continue;
    if (session !== undefined && agent.session !== session) continue;
    let reason: string | undefined;
    try {
      const carnet = store.forSession(agent.session);
      reason = leftOutReason(carnet, carnet.sessions.require(agent.session), agent);
    } catch (error) {
      reason = (error as Error).message;
    }
    if (reason === undefined) take.push(agent);
    else counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return { take, leftOut: [...counts].map(([reason, count]) => ({ reason, count })) };
}
