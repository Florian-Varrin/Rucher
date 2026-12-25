import { nextTick } from 'vue';

export function focusComposer(): Promise<void> {
  return nextTick().then(() =>
    document.querySelector<HTMLElement>('[data-testid="composer"]')?.focus(),
  );
}

const composerForm = (): HTMLFormElement | null =>
  document.activeElement?.closest('[data-testid="composer"]')?.closest('form') ?? null;

export const composerFocused = (): boolean => composerForm() !== null;

export const submitComposer = (): void =>
  void composerForm()?.dispatchEvent(new CustomEvent('steer'));

// The thread being read: the open window's, else the page's.
export const shownThread = (): HTMLElement | null =>
  (document.querySelector('dialog[open]') ?? document).querySelector<HTMLElement>(
    '[data-testid="thread"]',
  );

export const jumpInThread = (to: 'start' | 'end'): void =>
  void shownThread()?.dispatchEvent(new CustomEvent(`jump-${to}`));
