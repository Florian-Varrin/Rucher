import type { ActionNote, Carnet } from '@rucher/core';
import { actionLines } from './action-lines.ts';
import type { Emit } from './runner-events.ts';

/**
 * Records a gesture and tells clients; the returned function turns it into a failure. A line that
 * cannot be written never undoes the gesture.
 */
export function noteAction(
  carnet: Carnet,
  emit: Emit,
  session: string,
  { agents, ...gesture }: ActionNote,
): (reason: string) => void {
  const guarded = (write: () => void) => {
    try {
      write();
      emit('actions.changed', { session, lines: actionLines(carnet, session) });
    } catch (error) {
      console.error(`action line not told: ${(error as Error).message}`);
    }
  };
  let ids: string[] = [];
  guarded(() => {
    ids = carnet.agentLines.gesture(session, agents, gesture).map((line) => line.id);
  });
  return (reason) => guarded(() => carnet.agentLines.failGestures(ids, reason));
}
