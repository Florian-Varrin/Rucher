import {
  type AgentView,
  type Session,
  type SessionView,
  type StatusView,
  type SessionState,
} from '@rucher/carnet';
import type { SessionCan } from '@rucher/protocol';
import { agentAction, runTag, sessionTitle } from '@rucher/render';

export interface ViewCapabilities {
  // The harness can compact a conversation.
  compact: boolean;
}

export type EnrichedAgentView = AgentView & {
  actionText: string | null;
  runTag: string | null;
};

export type EnrichedSessionView = Omit<
  SessionView,
  'agents' | 'waiting' | 'blocked' | 'running'
> & {
  title: string;
  runTag: string | null;
  can: SessionCan;
  agents: EnrichedAgentView[];
  waiting: EnrichedAgentView[];
  blocked: EnrichedAgentView[];
  running: EnrichedAgentView[];
};

export type EnrichedStatusView = Omit<StatusView, 'sessions'> & { sessions: EnrichedSessionView[] };

type CanInput = Pick<Session, 'mode' | 'attachedTo' | 'status'> &
  Pick<SessionState, 'activity' | 'age'>;

export function sessionCan(session: CanInput, capabilities: ViewCapabilities): SessionCan {
  const live = session.age !== 'archived';
  const served = session.mode === 'server';
  const held = session.attachedTo !== null;
  return {
    resume: served && !held && live,
    takeOver: !served && !held && live,
    close: served && session.attachedTo?.kind === 'server',
    // As the archive itself decides: a session nothing runs for archives whatever waits in it.
    archive: live && (session.activity === 'idle' || (!held && session.status !== 'running')),
    message: served && held && live,
    compact: served && held && live && capabilities.compact,
  };
}

export function sessionExtras(
  session: Session,
  state: Pick<SessionState, 'activity' | 'age'>,
  capabilities: ViewCapabilities,
): { title: string; runTag: string | null; can: SessionCan } {
  return {
    title: sessionTitle(session),
    runTag: runTag(session),
    can: sessionCan({ ...session, ...state }, capabilities),
  };
}

export function enrichAgent(agent: AgentView): EnrichedAgentView {
  return { ...agent, actionText: agentAction(agent), runTag: runTag(agent) };
}

// What a client shows as it is, so none rebuilds a line or a rule from the raw view.
export function enrichStatusView(
  view: StatusView,
  capabilities: ViewCapabilities,
): EnrichedStatusView {
  return {
    ...view,
    sessions: view.sessions.map((session): EnrichedSessionView => {
      const byId = new Map(session.agents.map((agent) => [agent.id, enrichAgent(agent)]));
      const pick = (agents: readonly AgentView[]) => agents.map((agent) => byId.get(agent.id)!);
      return {
        ...session,
        title: sessionTitle(session),
        runTag: runTag(session),
        can: sessionCan(session, capabilities),
        agents: pick(session.agents),
        waiting: pick(session.waiting),
        blocked: pick(session.blocked),
        running: pick(session.running),
      };
    }),
  };
}
