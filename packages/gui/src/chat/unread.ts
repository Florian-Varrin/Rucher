import { computed, onMounted, onUnmounted, ref, type Ref, watch } from 'vue';
import { nearBottom } from './follow.ts';
import type { Box } from './paging.ts';
import { later, type Seen, type SeenEntry } from './seen.ts';
import type { Thread, ViewItem } from './thread.ts';

export const FADE_AFTER_MS = 3000;
export const FADE_MS = 600;

// What is new lies between these two times: what lands after `until` is read live.
export interface Visit {
  from: string | null;
  until: string;
  // A reply still streaming, new though it has no time.
  started?: string | undefined;
}

// The item the separator goes above; null: it is before the entries loaded.
export interface Marker {
  id: string | null;
}

function atOf(item: ViewItem): string | null {
  return 'at' in item ? (item.at ?? null) : null;
}

// The human's own messages and gestures, notices, context and work alone are never new.
function raises(item: ViewItem): boolean {
  if (item.kind === 'message') return item.role === 'assistant' && item.text !== '';
  if (item.kind === 'action') return item.line.by !== 'user';
  return item.kind === 'event' || item.kind === 'job';
}

export function markerOf(
  items: readonly ViewItem[],
  visit: Visit,
  loaded: Pick<Thread, 'start' | 'oldestAt'>,
): Marker | null {
  const { from, until, started } = visit;
  if (from === null) return null;
  const isNew = (at: string | null) => later(at, from) && !later(at, until);
  if (loaded.start && isNew(loaded.oldestAt)) return { id: null };
  const first = items.find((item) => raises(item) && (item.id === started || isNew(atOf(item))));
  return first ? { id: first.id } : null;
}

// The last row whose bottom edge the reader has reached, -1 for none.
export function lastRowSeen(view: Box, rows: readonly Box[]): number {
  const { bottom } = view.getBoundingClientRect();
  return rows.findLastIndex((row) => row.getBoundingClientRect().bottom <= bottom);
}

function streamingReplies(items: readonly ViewItem[]): string[] {
  return items
    .filter((item) => item.kind === 'message' && item.streaming && raises(item))
    .map((item) => item.id);
}

function newestOf(items: readonly ViewItem[]): SeenEntry | null {
  let newest: SeenEntry | null = null;
  for (const item of items) {
    const at = atOf(item);
    if (at && later(at, newest?.at)) newest = { id: item.id, at };
  }
  return newest;
}

// What the reader has in front of them.
export interface Sight {
  // The thread is displayed, in a visible window that has the focus.
  present: boolean;
  // A window is open over the thread.
  covered: boolean;
  atBottom: boolean;
  lastRow: number;
  marker: 'above' | 'inside' | 'below' | null;
}

export interface UnreadOptions {
  seen: Seen;
  key: () => string | null;
  thread: () => Thread | undefined;
  items: () => readonly ViewItem[];
  now?: () => number;
}

// The separator stays where the visit put it, until the reader comes back to something newer. It
// fades after a while in front of them.
export function createUnread(options: UnreadOptions) {
  const now = () => new Date(options.now?.() ?? Date.now()).toISOString();
  const visit = ref<Visit>({ from: null, until: now() });
  const cleared = ref(false);
  const fading = ref(false);
  const above = ref(false);
  // Whether the reader has been in front of this visit.
  let attended = false;
  // Where the reader was when they went away, and the replies then streaming.
  let left: { at: string; streaming: string[] } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const marker = computed(() => {
    const thread = options.thread();
    if (cleared.value || thread?.history !== 'loaded') return null;
    return markerOf(options.items(), visit.value, thread);
  });

  function dispose(): void {
    clearTimeout(timer);
    timer = undefined;
  }

  function cancel(): void {
    if (!fading.value) dispose();
  }

  function begin(from?: string, started?: string): void {
    dispose();
    const key = options.key();
    visit.value = {
      from: from ?? ((key && options.seen.last(key)?.at) || null),
      until: now(),
      started,
    };
    cleared.value = false;
    fading.value = false;
    above.value = false;
    attended = false;
    left = null;
  }

  // Never in front of this visit, the reader still is where it starts from.
  function leaving(key: string, thread: Thread): NonNullable<typeof left> {
    const newest = newestKnown(key, thread).at;
    return attended
      ? { at: newest, streaming: streamingReplies(options.items()) }
      : { at: visit.value.from ?? newest, streaming: [] };
  }

  function comeBack({ at, streaming }: NonNullable<typeof left>, thread: Thread): boolean {
    const started = streamingReplies(options.items()).find((id) => !streaming.includes(id));
    const before = marker.value?.id;
    if (!markerOf(options.items(), { from: at, until: now(), started }, thread)) return false;
    begin(at, started);
    return marker.value?.id !== before;
  }

  function newestKnown(key: string, thread: Thread): SeenEntry {
    const known = options.seen.last(key);
    const candidates = [
      newestOf(options.items()),
      thread.newestAt ? { id: thread.newest, at: thread.newestAt } : null,
      known?.arrived ? { id: known.id, at: known.arrived } : null,
    ];
    return candidates.reduce((a, b) => (later(b?.at, a?.at) ? b : a)) ?? { id: null, at: now() };
  }

  // Opening the thread is enough: the dot does not wait for a scroll. The time is this client's.
  function opened(): void {
    const key = options.key();
    const thread = options.thread();
    if (!key || thread?.history !== 'loaded') return;
    options.seen.open(key, now());
  }

  function look(sight: Sight): void {
    const key = options.key();
    const thread = options.thread();
    if (!key || thread?.history !== 'loaded') return cancel();
    let line = sight.marker;
    if (!sight.present) left ??= leaving(key, thread);
    else {
      // What was sighted is the separator that just moved.
      if (left && comeBack(left, thread)) line = null;
      left = null;
      attended = true;
    }
    above.value = marker.value !== null && (marker.value.id === null || line === 'above');
    if (!sight.present) return cancel();
    const entry = sight.atBottom
      ? newestKnown(key, thread)
      : newestOf(options.items().slice(0, sight.lastRow + 1));
    if (entry) options.seen.mark(key, entry);
    if (sight.covered || line !== 'inside' || !marker.value) return cancel();
    timer ??= setTimeout(() => {
      fading.value = true;
      timer = setTimeout(() => {
        cleared.value = true;
        above.value = false;
        timer = undefined;
      }, FADE_MS);
    }, FADE_AFTER_MS);
  }

  return { marker, fading, above, begin, look, opened, dispose };
}

export interface UnreadView extends UnreadOptions {
  scroller: Ref<HTMLElement | null>;
  rows: () => HTMLElement[];
  markerElement: () => HTMLElement | null;
  // How many items come before the first row.
  skipped: () => number;
  // Where the reader is says nothing of what they saw.
  placing: () => boolean;
  // The last row drawn is the thread's last.
  toEnd: () => boolean;
  covered: () => boolean;
}

export function useUnread(options: UnreadView) {
  const unread = createUnread(options);

  function markerSight(view: DOMRect): Sight['marker'] {
    const line = options.markerElement()?.getBoundingClientRect();
    if (!line) {
      const at = options.items().findIndex((item) => item.id === unread.marker.value?.id);
      return at >= 0 && at < options.skipped() ? 'above' : null;
    }
    if (line.bottom < view.top) return 'above';
    return line.top > view.bottom ? 'below' : 'inside';
  }

  function lastOf(view: Box): number {
    const last = lastRowSeen(view, options.rows());
    return last < 0 ? last : last + options.skipped();
  }

  const present = () => document.visibilityState === 'visible' && document.hasFocus();

  function look(): void {
    if (present()) unread.opened();
    const element = options.scroller.value;
    if (!element || options.placing()) return;
    const atBottom = options.toEnd() && nearBottom(element);
    unread.look({
      present: element.clientHeight > 0 && present(),
      covered: options.covered(),
      atBottom,
      lastRow: atBottom ? -1 : lastOf(element),
      marker: markerSight(element.getBoundingClientRect()),
    });
  }

  watch(options.key, () => unread.begin(), { immediate: true });
  // Selecting the thread clears its dot at once, even if the window is away.
  watch(
    () => [options.key(), options.thread()?.history],
    () => unread.opened(),
    { flush: 'post', immediate: true },
  );
  // A live arrival, or one merged from another window, clears only while this window is in front.
  watch(
    () => {
      const key = options.key();
      return [options.items().length, key ? options.seen.last(key)?.arrived : undefined];
    },
    () => {
      if (present()) unread.opened();
    },
    { flush: 'post' },
  );
  watch(options.covered, () => look(), { flush: 'post' });
  // The separator just drawn, or the entries a turn's end read again.
  watch(
    () => [unread.marker.value?.id, options.thread()?.history, options.thread()?.newestAt],
    () => look(),
    { flush: 'post' },
  );
  onMounted(() => {
    window.addEventListener('focus', look);
    window.addEventListener('blur', look);
    document.addEventListener('visibilitychange', look);
  });
  onUnmounted(() => {
    window.removeEventListener('focus', look);
    window.removeEventListener('blur', look);
    document.removeEventListener('visibilitychange', look);
    unread.dispose();
  });

  return {
    marker: unread.marker,
    fading: unread.fading,
    above: unread.above,
    look,
  };
}
