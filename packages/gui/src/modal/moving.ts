import type { Desk } from '../desk/store.ts';
import { treeOf } from '../tree/tree.ts';

// Changes whenever a step of the session may stand elsewhere. From the snapshot alone, so a change
// is read once: its `seq` moves with every change entry, the rest with what only events tell, an
// ask of a runner or the machine's room.
export function movingOf(state: Desk['state'], session: string): string {
  const found = treeOf(state)
    .flatMap((workspace) => workspace.sessions)
    .find((item) => item.id === session);
  return JSON.stringify([
    state.snapshot?.seq,
    found?.pending.map((item) => [item.id, item.title]),
    found?.view?.jobs.map((job) => job.steps),
    found?.view?.agents.map((one) => [
      one.name,
      one.status,
      one.state,
      one.note,
      one.waitingForRoom,
    ]),
  ]);
}
