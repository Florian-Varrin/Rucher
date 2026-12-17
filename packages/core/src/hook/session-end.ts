import type { Carnet } from '../carnet.ts';
import type { HarnessSessionEndPayload, HarnessStopPayload } from '../harnesses/registry.ts';
import type { Session } from '@rucher/carnet';

export function handleSessionEnd(
  carnet: Carnet,
  payload: HarnessSessionEndPayload,
): Session | undefined {
  if (!carnet.sessions.get(payload.session_id)) return undefined;
  carnet.turn.end(payload.session_id);
  return carnet.sessions.end(payload.session_id);
}

// A failed turn stays visible until the next one starts, so the human sees it went wrong.
export function handleStop(carnet: Carnet, payload: HarnessStopPayload): void {
  if (payload.failed) carnet.turn.fail(payload.session_id);
  else carnet.turn.end(payload.session_id);
}
