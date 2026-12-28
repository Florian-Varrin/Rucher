import type { Chat } from '../chat/store.ts';
import type { JobDoneState } from '../desk/job-done.ts';
import type { Series } from '../item/store.ts';
import type { Launcher } from '../launch/store.ts';
import type { TreeSession } from '../tree/tree.ts';

interface Holders {
  chat: Pick<Chat, 'saveUnsent'>;
  series: Pick<Series, 'holdsAnswer'>;
  launcher: Pick<Launcher, 'unsent'>;
  jobDone: Pick<JobDoneState, 'drafts'>;
  sessions: () => readonly Pick<TreeSession, 'id' | 'view'>[];
}

/** Saves the unsent messages as drafts; false when a restart would still lose some text. */
export function createSaveUnsent({ chat, series, launcher, jobDone, sessions }: Holders) {
  // Only what can still be opened, to be sent or cleared.
  function launchHeld(): boolean {
    return launcher.unsent().some(({ session, proposal }) => {
      const found = sessions().find((one) => one.id === session);
      if (proposal === null) return found !== undefined;
      return found?.view?.proposals.some((one) => one.id === proposal) === true;
    });
  }

  function summaryHeld(): boolean {
    return sessions().some(({ id, view }) =>
      view?.jobs.some((job) => job.can?.done && jobDone.drafts[`${id}/${job.id}`]?.trim()),
    );
  }

  return async (): Promise<boolean> => {
    if ((await series.holdsAnswer()) || launchHeld() || summaryHeld()) return false;
    return chat.saveUnsent();
  };
}
