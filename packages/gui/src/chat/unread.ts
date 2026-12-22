import { computed, onMounted, onUnmounted, ref, type Ref, watch } from 'vue';
import { nearBottom } from './follow.ts';
import type { Box } from './paging.ts';
import { later, type Seen, type SeenEntry } from './seen.ts';
import type { Thread, ViewItem } from './thread.ts';

export const FADE_AFTER_MS = 4000;
export const FADE_MS = 600;

// What was seen when the reader came, and when that was: what lands later is read live.
export interface Visit {
  from: string | null;
  until: string;
}

// The item the separator goes above; null: it is before the entries loaded.
export interface Marker {
  id: string | null;
}

function atOf(item: ViewItem): string | null {
  return 'at' in item ? (item.at ?? null) : null;
}

// The human's own messages, notices, context and work alone are never new.
function raises(item: ViewItem): boolean {
  if (item.kind === 'message') return item.role === 'assistant' && item.text !== '';
  return item.kind === 'event' || item.kind === 'events';
}

export function markerOf(
  items: readonly ViewItem[],
  visit: Visit,
  loaded: Pick<Thread, 'start' | 'oldestAt'>,
): Marker | null {
  const { from, until } = visit;
  if (from === null) return null;
  const isNew = (at: string | null) => later(at, from) && !later(at, until);
  if (loaded.start && isNew(loaded.oldestAt)) return { id: null };
  const first = items.find((item) => raises(item) && isNew(atOf(item)));
  return first ? { id: first.id } : null;
}

// The last row whose bottom edge the reader has reached, -1 for none.
export function lastRowSeen(view: Box, rows: readonly Box[]): number {
  const { bottom } = view.getBoundingClientRect();
  return rows.findLastIndex((row) => row.getBoundingClientRect().bottom <= bottom);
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

// The separator stays where the visit put it. It fades once the reader has had it in view and is
// at the bottom: landing there with the separator far above does not count.
export function createUnread(options: UnreadOptions) {
  const now = () => new Date(options.now?.() ?? Date.now()).toISOString();
  const visit = ref<Visit>({ from: null, until: now() });
  const cleared = ref(false);
  const fading = ref(false);
  const above = ref(false);
  let present = false;
  let met = false;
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

  function begin(): void {
    dispose();
    const key = options.key();
    visit.value = { from: (key && options.seen.last(key)?.at) || null, until: now() };
    cleared.value = false;
    fading.value = false;
    above.value = false;
    met = false;
  }

  function seenAtBottom(key: string, thread: Thread): SeenEntry {
    const known = options.seen.last(key);
    const candidates = [
      newestOf(options.items()),
      thread.newestAt ? { id: thread.newest, at: thread.newestAt } : null,
      known?.arrived ? { id: known.id, at: known.arrived } : null,
    ];
    return candidates.reduce((a, b) => (later(b?.at, a?.at) ? b : a)) ?? { id: null, at: now() };
  }

  function look(sight: Sight): void {
    const returned = sight.present && !present;
    present = sight.present;
    const key = options.key();
    const thread = options.thread();
    if (!key || thread?.history !== 'loaded') return;
    if (returned && !marker.value) begin();
    above.value = marker.value !== null && (marker.value.id === null || sight.marker === 'above');
    if (!present) return;
    const entry = sight.atBottom
      ? seenAtBottom(key, thread)
      : newestOf(options.items().slice(0, sight.lastRow + 1));
    if (entry) options.seen.mark(key, entry);
    if (sight.marker === 'inside') met = true;
    if (met && sight.atBottom && marker.value && !timer) {
      timer = setTimeout(() => {
        fading.value = true;
        timer = setTimeout(() => {
          cleared.value = true;
          above.value = false;
          timer = undefined;
        }, FADE_MS);
      }, FADE_AFTER_MS);
    }
  }

  return { marker, fading, above, begin, look, dispose };
}

export interface UnreadView extends UnreadOptions {
  scroller: Ref<HTMLElement | null>;
  rows: () => HTMLElement[];
}

export function useUnread(options: UnreadView) {
  const unread = createUnread(options);

  function markerElement(): HTMLElement | null {
    return options.scroller.value?.querySelector<HTMLElement>('.new-marker') ?? null;
  }

  function markerSight(view: DOMRect): Sight['marker'] {
    const line = markerElement()?.getBoundingClientRect();
    if (!line) return null;
    if (line.bottom < view.top) return 'above';
    return line.top > view.bottom ? 'below' : 'inside';
  }

  function look(): void {
    const element = options.scroller.value;
    if (!element) return;
    const atBottom = nearBottom(element);
    unread.look({
      present:
        element.clientHeight > 0 && document.visibilityState === 'visible' && document.hasFocus(),
      atBottom,
      lastRow: atBottom ? -1 : lastRowSeen(element, options.rows()),
      marker: markerSight(element.getBoundingClientRect()),
    });
  }

  watch(options.key, () => unread.begin(), { immediate: true });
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
    markerElement,
  };
}
