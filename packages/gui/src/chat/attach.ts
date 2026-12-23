import type { Desk, Target } from '../desk/store.ts';

// Moves a detached terminal session to the server for a message written in it.
export async function attachForMain(
  desk: Pick<Desk, 'resumeSession'>,
  written: Target,
): Promise<void> {
  await desk.resumeSession(written.session, { takeOver: true });
}
