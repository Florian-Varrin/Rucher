import { reactive, watch } from 'vue';

// What the modal shows: the detail of an item, or an agent's thread.
export interface ModalView {
  type: 'plan' | 'job' | 'report' | 'triage' | 'thread';
  session: string;
  // Empty for a job.
  agent: string;
  job?: number | undefined;
  // The step a graph opens on.
  step?: string | null | undefined;
  // The graph a thread was opened from, where Esc goes back.
  back?: Pick<ModalView, 'type' | 'agent' | 'job' | 'step'> | undefined;
}

export const EDIT_PREFIX = 'rucher.gui.plan-edit.';

export interface PlanEdit {
  session: string;
  agent: string;
  text: string;
  // The version a save is made over.
  base: number;
  // What the text is compared with to say it changed.
  original: string;
  // The newer version that refused a save.
  refused?: { version: number; content: string } | undefined;
  // The text is an earlier one put back: nothing refused it, saving replaces that version.
  restored?: boolean | undefined;
}

export const planKey = (session: string, agent: string): string => `${session}/${agent}`;

export const changed = (edit: PlanEdit): boolean => edit.text !== edit.original;

type Storage_ = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

// Where the browser says what another window stored.
interface Windows {
  addEventListener?(type: 'storage', listener: (event: StorageEvent) => void): void;
}

const parse = (text: string): PlanEdit | undefined => {
  try {
    return JSON.parse(text) as PlanEdit;
  } catch {
    return undefined;
  }
};

const unsettled = (edit: PlanEdit | undefined): boolean =>
  edit !== undefined && (changed(edit) || edit.refused !== undefined);

function read(storage: Storage_ | undefined): Record<string, PlanEdit> {
  const edits: Record<string, PlanEdit> = {};
  for (let index = 0; index < (storage?.length ?? 0); index++) {
    const name = storage!.key(index);
    if (!name?.startsWith(EDIT_PREFIX)) continue;
    // Unreadable: left where it is.
    const edit = parse(storage!.getItem(name)!);
    if (edit) edits[name.slice(EDIT_PREFIX.length)] = edit;
  }
  return edits;
}

export function createModal(
  storage: Storage_ | undefined = globalThis.localStorage,
  windows: Windows = globalThis,
) {
  const state = reactive({
    view: null as ModalView | null,
    // Plan texts not saved yet: they outlive the modal, the session in view and a reload.
    edits: read(storage),
    // Those another window was heard storing.
    others: {} as Record<string, PlanEdit>,
    // The last plan version saved from here, and the one it was made from.
    saved: null as { session: string; agent: string; version: number; base: number } | null,
  });
  const entries = (): [string, string][] =>
    Object.entries(state.edits).map(([key, edit]) => [key, JSON.stringify(edit)]);
  // Only what this window changed is written, so another window's edits stay.
  let written = new Map(entries());
  // Read at start and untouched since: they follow the window that writes them.
  const followed = new Set(written.keys());
  watch(
    entries,
    (next) => {
      const now = new Map(next);
      try {
        for (const [key, text] of now) {
          if (written.get(key) === text) continue;
          followed.delete(key);
          storage?.setItem(EDIT_PREFIX + key, text);
        }
        for (const key of written.keys()) {
          if (now.has(key)) continue;
          followed.delete(key);
          storage?.removeItem(EDIT_PREFIX + key);
        }
      } catch {
        // Kept in memory only.
      }
      written = now;
    },
    { flush: 'sync' },
  );
  windows.addEventListener?.('storage', ({ key: name, newValue }) => {
    if (!name?.startsWith(EDIT_PREFIX)) return;
    const key = name.slice(EDIT_PREFIX.length);
    const edit = newValue === null ? undefined : parse(newValue);
    if (edit) state.others[key] = edit;
    else delete state.others[key];
    if (!followed.has(key)) return;
    // Known as stored before it changes here, so it is not written back.
    if (edit) {
      written.set(key, JSON.stringify(edit));
      state.edits[key] = edit;
    } else {
      written.delete(key);
      delete state.edits[key];
      followed.delete(key);
    }
  });
  return {
    state,
    open(view: ModalView): void {
      state.view = view;
    },
    close(): void {
      state.view = null;
    },
    // Where an edit of this plan is neither saved nor discarded.
    pending(session: string, agent: string): 'here' | 'elsewhere' | undefined {
      const key = planKey(session, agent);
      const own = unsettled(state.edits[key]);
      if (own && !followed.has(key)) return 'here';
      if (unsettled(state.others[key])) return 'elsewhere';
      return own ? 'here' : undefined;
    },
    // Another window's edit becomes this one's, to save or to discard.
    takeOver(session: string, agent: string): void {
      const key = planKey(session, agent);
      const edit = state.others[key];
      if (!edit) return;
      delete state.others[key];
      followed.delete(key);
      state.edits[key] = { ...edit };
    },
    // The first unsaved plan edit of a session.
    unsaved(session: string | undefined): PlanEdit | undefined {
      return Object.values(state.edits).find((edit) => edit.session === session && changed(edit));
    },
  };
}

export type Modal = ReturnType<typeof createModal>;
