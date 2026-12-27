import { computed, shallowRef, watch } from 'vue';
import type { ViewItem } from './thread.ts';

// Rows a thread opens with, and the least drawn at once after.
export const TAIL = 30;
// Rows drawn above the one a jump or a return aims at.
export const LEAD = 8;
const GROWTH = 100;

interface Held {
  key: string;
  id: string;
  // From the end, for when the row is gone.
  back: number;
}

// `placing`: the scroll position says nothing yet: nothing reads it, nothing draws on it.
// `partial`: rows below the drawn ones are still to come: the last drawn is not the thread's end.
// `whole`: drawn to the end.
export type Phase = 'placing' | 'partial' | 'whole';

export interface DrawnOptions {
  key: () => string | null;
  items: () => readonly ViewItem[];
  // The history is read: the first row drawn can be held.
  settled: () => boolean;
}

// The rows of a thread that are drawn: its end at first, then what was asked above it.
export function useDrawn(options: DrawnOptions) {
  const held = shallowRef<Held | null>(null);
  // Rows not drawn yet at the end.
  const below = shallowRef(0);
  const placing = shallowRef(false);

  const from = computed(() => {
    const items = options.items();
    const first = held.value;
    if (!first || first.key !== options.key()) return Math.max(0, items.length - TAIL);
    const at = items.findIndex((item) => item.id === first.id);
    return at >= 0 ? at : Math.max(0, items.length - first.back);
  });
  const rows = computed(() => {
    const items = options.items();
    return items.slice(from.value, Math.max(from.value + 1, items.length - below.value));
  });
  const phase = computed<Phase>(() =>
    placing.value ? 'placing' : below.value > 0 ? 'partial' : 'whole',
  );

  function hold(index: number): void {
    const key = options.key();
    const items = options.items();
    const at = Math.max(0, index);
    const item = items[at];
    if (key && item) held.value = { key, id: item.id, back: items.length - at };
  }

  watch(
    [options.key, options.items],
    () => {
      if (options.settled()) hold(from.value);
    },
    { immediate: true, flush: 'post' },
  );

  return {
    from,
    rows,
    phase,
    // Rows are missing at the end, whatever the phase.
    unfinished: computed(() => below.value > 0),
    above(index: number): void {
      hold(Math.min(index, from.value));
    },
    moving(): void {
      placing.value = true;
    },
    moved(): void {
      placing.value = false;
    },
    // Only the rows around that one: `grow` draws what follows.
    around(index: number): void {
      const at = Math.max(0, index - LEAD);
      hold(at);
      below.value = Math.max(0, options.items().length - at - LEAD - TAIL);
    },
    grow(): void {
      below.value = Math.max(0, below.value - GROWTH);
    },
    whole(): void {
      below.value = 0;
    },
    // Back to the end of the thread alone.
    end(): void {
      held.value = null;
      below.value = 0;
      placing.value = false;
    },
  };
}
