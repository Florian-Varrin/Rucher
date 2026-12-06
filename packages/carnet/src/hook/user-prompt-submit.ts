import type { Carnet } from '../carnet.ts';
import type { HookHost, HostPromptPayload } from '../hosts/host.ts';
import type { Session } from '../sessions.ts';
import type { TurnOptions } from '../turn.ts';

export function handleUserPromptSubmit(
  carnet: Carnet,
  host: HookHost,
  payload: HostPromptPayload,
  options: TurnOptions = {},
): Session {
  carnet.sessions.ensure(payload.session_id, payload.cwd);
  if (options.trackTurn ?? true) carnet.turn.start(payload.session_id);
  carnet.notes.recordActiveDay();
  return carnet.sessions.adoptTitle(payload.session_id, host.promptTitle(payload));
}
