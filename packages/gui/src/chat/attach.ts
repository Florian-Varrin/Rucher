import { nextTick } from 'vue';
import type { Desk, Target } from '../desk/store.ts';
import { threadKey } from './store.ts';

// Moves a detached terminal session to the server for a message written in one of its threads. Its
// message goes to the main, so the main shows from then on, whether the send succeeds or not.
export async function attachForMain(
  desk: Pick<Desk, 'resumeSession' | 'select'>,
  written: Target,
  shown: () => Target | null,
): Promise<void> {
  await desk.resumeSession(written.session, { takeOver: true });
  const now = shown();
  if (written.agent === null || !now || threadKey(now) !== threadKey(written)) return;
  desk.select({ session: written.session, agent: null });
  await nextTick();
}
