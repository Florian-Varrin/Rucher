import type { Carnet } from '../carnet.ts';
import type { HarnessHooks, HarnessPromptPayload } from '../harnesses/registry.ts';
import type { Session } from '@rucher/carnet';

export function handleUserPromptSubmit(
  carnet: Carnet,
  hooks: HarnessHooks,
  payload: HarnessPromptPayload,
): Session {
  carnet.sessions.ensure(payload.session_id, payload.cwd);
  carnet.turn.start(payload.session_id);
  carnet.notes.recordActiveDay();
  return carnet.sessions.adoptTitle(payload.session_id, hooks.promptTitle(payload));
}
