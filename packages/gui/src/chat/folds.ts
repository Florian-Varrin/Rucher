import { nextTick, reactive } from 'vue';

export const FOLDS_KEY = 'rucher.gui.folds';

export type FoldKind = 'thoughts' | 'tools';

export interface Folds {
  readonly open: Record<FoldKind, boolean>;
  toggle(kind: FoldKind): void;
}

function stored(text: string | null | undefined): Record<FoldKind, boolean> {
  let value: unknown;
  try {
    value = JSON.parse(text ?? 'null');
  } catch {
    value = null;
  }
  const kept = (typeof value === 'object' && value !== null ? value : {}) as Partial<
    Record<FoldKind, unknown>
  >;
  return { thoughts: kept.thoughts === true, tools: kept.tools === true };
}

// One state per kind of row: every thought, or every tool group, opens and folds together.
export function createFolds(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined): Folds {
  const open = reactive(stored(storage?.getItem(FOLDS_KEY)));
  return {
    open,
    toggle(kind) {
      open[kind] = !open[kind];
      storage?.setItem(FOLDS_KEY, JSON.stringify(open));
    },
  };
}

export const folds = createFolds(globalThis.localStorage);

// The rows above change height too: the clicked one stays where the reader clicked it.
export async function toggleInPlace(kind: FoldKind, clicked: Element): Promise<void> {
  const scroller = clicked.closest<HTMLElement>('[role="log"]');
  const top = clicked.getBoundingClientRect().top;
  folds.toggle(kind);
  await nextTick();
  if (!scroller) return;
  scroller.scrollTop += clicked.getBoundingClientRect().top - top;
  // An unchanged position fires nothing, and a thread still following would jump to its new end.
  scroller.dispatchEvent(new Event('scroll'));
}
