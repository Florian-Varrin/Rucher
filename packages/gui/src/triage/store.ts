import type { MethodResult } from '@rucher/protocol';
import type { Desk } from '../desk/store.ts';
import type { Decision } from './triage.ts';

// The calls of the triage card.
export function createTriage(desk: Pick<Desk, 'request'>) {
  return {
    list(session: string, agent: string): Promise<MethodResult<'findings.list'>> {
      return desk.request('findings.list', { session, agent, all: true });
    },
    // The server launches the agents the round routed to: the result lists them.
    decide(
      session: string,
      agent: string,
      decisions: Decision[],
    ): Promise<MethodResult<'findings.decide'>> {
      return desk.request('findings.decide', { session, agent, decisions });
    },
    // The name the server would give an agent fixing this finding; null when it has none.
    async agentName(session: string, kind: string, task: string): Promise<string | null> {
      const { name } = await desk.request('launch.suggest', { session, kind, task });
      return name;
    },
  };
}

export type Triage = ReturnType<typeof createTriage>;
