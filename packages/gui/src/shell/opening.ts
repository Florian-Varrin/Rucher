import { watch } from 'vue';
import type { DeskState } from '../desk/store.ts';
import { itemOf } from '../desk/jobs.ts';
import { treeOf } from '../tree/tree.ts';

interface OpeningHost {
  // What the supervisor has open: any of them changing is theirs.
  shown: (() => unknown)[];
  close(): void;
  reveal(session: string): void;
  open(item: string): void;
}

/** What a notification or the launch asked for: its session, then what waits there. */
export function followOpening(
  state: Pick<
    DeskState,
    'opening' | 'snapshot' | 'sessions' | 'unviewed' | 'selected' | 'connection'
  >,
  host: OpeningHost,
): void {
  let revealed: DeskState['opening'] = null;
  watch(
    () =>
      [state.opening, state.snapshot, state.sessions, state.unviewed, state.connection] as const,
    ([wanted]) => {
      if (!wanted || state.connection !== 'open') return;
      const session = treeOf(state)
        .flatMap((item) => item.sessions)
        .find((item) => item.id === wanted.session);
      if (!session) return;
      const item = itemOf(session.pending, wanted.agent);
      if (revealed !== wanted) {
        revealed = wanted;
        host.close();
        host.reveal(session.id);
      }
      // pending.list of a session the snapshot leaves out can arrive after the first watch.
      if (!item && session.waiting > 0 && session.pending.length === 0) return;
      state.opening = null;
      if (item) host.open(item.id);
    },
  );
  watch(
    () => state.selected,
    (selected) => {
      if (state.opening && selected?.session !== state.opening.session) state.opening = null;
    },
  );
  watch(host.shown, (now, before) => {
    if (now.some((value, index) => value && value !== before[index])) state.opening = null;
  });
}
