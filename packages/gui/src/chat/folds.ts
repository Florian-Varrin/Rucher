import {
  computed,
  inject,
  type InjectionKey,
  nextTick,
  onBeforeUpdate,
  onUpdated,
  reactive,
} from 'vue';
import { direction, stepOf } from '../shell/commands.ts';
import { focusComposer } from './focus.ts';

export type FoldKind = 'thought' | 'tool' | 'call' | 'job' | 'reply' | 'event' | 'context';

// The open lines of one thread, by member id.
export type Folds = Set<string>;

export const FOLDS: InjectionKey<() => Folds> = Symbol('folds');

export const createFolds = (): Folds => reactive(new Set<string>());

const threads = new Map<string, Folds>();

export function threadFolds(thread: string): Folds {
  let folds = threads.get(thread);
  if (!folds) threads.set(thread, (folds = createFolds()));
  return folds;
}

// A line is open when one of its members is: it takes new members without changing.
export const isOpen = (folds: Folds, members: readonly string[]): boolean =>
  members.some((member) => folds.has(member));

export function toggleFold(folds: Folds, members: readonly string[]): void {
  const open = isOpen(folds, members);
  for (const member of members) {
    if (open) folds.delete(member);
    else folds.add(member);
  }
}

const membersOf = (line: HTMLElement): string[] => (line.dataset.fold ?? '').split(' ');

function foldLines(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-fold]')).filter(
    (line) => line.getClientRects().length > 0,
  );
}

const reachable = (): HTMLElement[] =>
  typeof document === 'undefined'
    ? []
    : foldLines(document.querySelector('dialog[open]') ?? document);

export const hasFoldLines = (): boolean => reachable().length > 0;

// The line before or after the selected one; the last one while none is.
export function selectLine(delta: 1 | -1): void {
  const lines = reachable();
  const at = lines.indexOf(document.activeElement as HTMLElement);
  const line = at < 0 ? lines.at(-1) : (lines[at + delta] ?? lines[at]);
  line?.focus({ preventScroll: true });
  line?.scrollIntoView({ block: 'nearest' });
}

function leave(line: HTMLElement): void {
  const thread = line.closest<HTMLElement>('[data-testid="thread"]');
  const dock = document.querySelector<HTMLElement>('[data-testid="item-dock"]');
  if (line.closest('dialog')) thread?.focus();
  else if (dock) dock.focus();
  else {
    void focusComposer().then(() => {
      if (document.activeElement === line) thread?.focus();
    });
  }
}

const isToggleKey = (event: KeyboardEvent): boolean =>
  (event.ctrlKey || event.metaKey) &&
  !event.altKey &&
  !event.shiftKey &&
  event.key.toLowerCase() === 'o';

export const isLineToggle = (event: KeyboardEvent): boolean =>
  isToggleKey(event) && Boolean((event.target as Element | null)?.closest?.('[data-fold]'));

export function lineKey(event: KeyboardEvent): void {
  const line = event.currentTarget as HTMLElement;
  const take = (): void => {
    event.preventDefault();
    event.stopPropagation();
  };
  if (isToggleKey(event)) {
    take();
    if (!event.repeat) line.click();
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const way = direction(event);
  if (way === 'up' || way === 'down') {
    take();
    selectLine(stepOf(way));
  } else if (way) {
    take();
    if (line.getAttribute('aria-expanded') === String(way === 'left')) line.click();
  } else if (event.key === 'Escape') {
    take();
    leave(line);
  } else if (event.key === 'Enter' || event.key === ' ') {
    // The line's own click: what holds the thread must not take it too.
    event.stopPropagation();
    if (event.repeat) event.preventDefault();
  }
}

// The rows around change height too: the line stays where the reader saw it.
async function toggleInPlace(
  folds: Folds,
  members: readonly string[],
  line: HTMLElement,
): Promise<void> {
  // WebKit does not focus what is clicked.
  line.focus({ preventScroll: true });
  const scroller = line.closest<HTMLElement>('[role="log"]');
  const top = line.getBoundingClientRect().top;
  toggleFold(folds, members);
  await nextTick();
  if (!scroller) return;
  scroller.scrollTop += line.getBoundingClientRect().top - top;
  // An unchanged position fires nothing, and a thread still following would jump to its new end.
  scroller.dispatchEvent(new Event('scroll'));
}

/** A foldable line: whether it is open, and what its head element binds. */
export function useFold(kind: FoldKind, ids: () => readonly string[]) {
  const folds = inject(
    FOLDS,
    () => {
      const own = createFolds();
      return () => own;
    },
    true,
  );
  const members = computed(() => ids().map((id) => `${kind}:${id}`));
  const open = computed(() => isOpen(folds(), members.value));
  const line = computed(() => ({
    'data-fold': members.value.join(' '),
    'aria-expanded': open.value,
    onClick: (event: Event) => {
      event.preventDefault();
      void toggleInPlace(folds(), members.value, event.currentTarget as HTMLElement);
    },
    onKeydown: lineKey,
  }));
  return { open, line };
}

// A row rebuilt under the selection, as when an older chunk joins it, would drop the focus.
export function useKeptSelection(root: () => HTMLElement | null): void {
  let held: HTMLElement | null = null;
  onBeforeUpdate(() => {
    const active = document.activeElement as HTMLElement | null;
    held = active?.dataset.fold !== undefined && root()?.contains(active) ? active : null;
  });
  onUpdated(() => {
    const area = root();
    if (!held || !area || document.activeElement === held) return;
    const members = new Set(membersOf(held));
    const next = held.isConnected
      ? held
      : foldLines(area).find((line) => membersOf(line).some((member) => members.has(member)));
    next?.focus({ preventScroll: true });
    held = null;
  });
}
