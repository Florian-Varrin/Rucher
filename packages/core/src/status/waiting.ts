import type { AgentView, SessionView } from '@rucher/carnet';
import type { Carnet } from '../carnet.ts';
import { waitingEntries } from '../pending.ts';

/**
 * What waits on the user in a session, as the server lists it: an agent's row where one waits, the
 * item's title otherwise. Permissions are not in it: only the process that runs them knows them.
 */
export function waitingRows(
  carnet: Carnet,
  view: SessionView,
  // The view holds this kind's agents only: what has no agent row is of no kind.
  kind?: string,
): (AgentView | string)[] {
  if (view.age === 'archived') return [];
  const closed = view.attachedTo?.kind !== 'server' || carnet.serverGone;
  const rows = new Map(view.waiting.map((agent) => [agent.name, agent]));
  return waitingEntries(carnet, view, { forkUnavailable: null, closed }).flatMap(
    ({ agent, title }): (AgentView | string)[] => {
      if (agent) return [rows.get(agent)!];
      return kind ? [] : [title!];
    },
  );
}
