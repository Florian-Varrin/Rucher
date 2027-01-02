import { reactive } from 'vue';

// The last entry of a thread the human has seen: everything up to its time is seen. A live reply
// has another id in the history, so entries compare by time.
export interface SeenEntry {
  id: string | null;
  at: string;
}

export interface ThreadSeen extends SeenEntry {
  // The last reply that reached this client.
  arrived?: string;
  // When the thread was last opened: the dot uses this, the separator still uses `at`.
  opened?: string;
}

// By thread key. A thread never opened has none.
export interface SeenStore {
  get(thread: string): ThreadSeen | undefined;
  set(thread: string, seen: ThreadSeen): void;
}

const SEEN_KEY = 'rucher.gui.seen';
export const MAX_THREADS = 500;

export function later(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a) return false;
  return !b || Date.parse(a) > Date.parse(b);
}

function parse(text: string | null | undefined): Record<string, ThreadSeen> {
  try {
    const saved: unknown = JSON.parse(text ?? 'null');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {};
    return Object.fromEntries(
      Object.entries(saved as Record<string, ThreadSeen | null>).filter(
        (entry): entry is [string, ThreadSeen] => !Number.isNaN(Date.parse(entry[1]?.at ?? '')),
      ),
    );
  } catch {
    return {};
  }
}

// Kept in memory where the storage is refused.
export function localSeenStore(
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined,
  window: Pick<Window, 'addEventListener'> | undefined = globalThis.window,
): SeenStore {
  let saved: string | null | undefined;
  try {
    saved = storage?.getItem(SEEN_KEY);
  } catch {
    saved = null;
  }
  const threads = reactive(parse(saved));

  // Another window of the same client wrote: the later of both sides wins.
  window?.addEventListener('storage', (event) => {
    if (event.key !== SEEN_KEY) return;
    for (const [thread, theirs] of Object.entries(parse(event.newValue))) {
      const ours = threads[thread];
      const seen = !ours || later(theirs.at, ours.at) ? theirs : ours;
      const arrived = later(theirs.arrived, ours?.arrived) ? theirs.arrived : ours?.arrived;
      const opened = later(theirs.opened, ours?.opened) ? theirs.opened : ours?.opened;
      threads[thread] = {
        id: seen.id,
        at: seen.at,
        ...(arrived ? { arrived } : {}),
        ...(opened ? { opened } : {}),
      };
    }
  });

  return {
    get: (thread) => threads[thread],
    set(thread, seen) {
      threads[thread] = seen;
      const keys = Object.keys(threads);
      if (keys.length > MAX_THREADS) {
        const oldest = keys
          .filter((key) => key !== thread)
          .toSorted((a, b) => Date.parse(threads[a]!.at) - Date.parse(threads[b]!.at));
        for (const key of oldest.slice(0, keys.length - MAX_THREADS)) delete threads[key];
      }
      try {
        storage?.setItem(SEEN_KEY, JSON.stringify(threads));
      } catch {
        // Kept in memory for this run.
      }
    },
  };
}

export interface Seen {
  last(thread: string): ThreadSeen | undefined;
  // Only moves forward.
  mark(thread: string, entry: SeenEntry): void;
  arrived(thread: string, at: string): void;
  // Opening clears the dot without moving what the separator counts as seen.
  open(thread: string, at: string): void;
  unread(thread: string): boolean;
  // Opening a session clears its row; agents keep their own dots.
  openSession(session: string, at: string): void;
  sessionOpened(session: string): string | undefined;
}

export function createSeen(store: SeenStore): Seen {
  return {
    last: (thread) => store.get(thread),
    mark(thread, entry) {
      const known = store.get(thread);
      if (later(entry.at, known?.at)) store.set(thread, { ...known, id: entry.id, at: entry.at });
    },
    arrived(thread, at) {
      const known = store.get(thread);
      if (known && later(at, known.arrived)) store.set(thread, { ...known, arrived: at });
    },
    open(thread, at) {
      const known = store.get(thread);
      if (known && later(at, known.opened)) store.set(thread, { ...known, opened: at });
    },
    unread(thread) {
      const known = store.get(thread);
      if (!known) return false;
      const cleared = later(known.opened, known.at) ? known.opened : known.at;
      return later(known.arrived, cleared);
    },
    openSession(session, at) {
      const key = `session:${session}`;
      const known = store.get(key);
      if (!known || later(at, known.at)) store.set(key, { id: null, at, opened: at });
    },
    sessionOpened(session) {
      return store.get(`session:${session}`)?.at;
    },
  };
}
