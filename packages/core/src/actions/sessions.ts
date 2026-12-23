import { gitCleanup } from '../code/git-clean.ts';
import type { Carnet } from '../carnet.ts';
import type { Session } from '@rucher/carnet';

export interface ArchiveSessionOptions {
  purge?: boolean | undefined;
  // The session archives itself: its own running turn is not work.
  own?: boolean | undefined;
  // A permission only the server knows is pending.
  permissionPending?: boolean | undefined;
  report?: ((line: string) => void) | undefined;
}

// Idle sessions only (SESSION_NOT_IDLE otherwise); unshipped branches are kept and reported.
export function archiveSession(
  carnet: Carnet,
  id: string,
  options: ArchiveSessionOptions = {},
): Session & { transcripts: string[] } {
  const archived = carnet.sessions.drop(id, {
    purge: options.purge,
    byHand: true,
    overlay: { permissionPending: options.permissionPending, ownTurn: options.own },
  });
  if (options.report) gitCleanup(carnet, options.report);
  return archived;
}
