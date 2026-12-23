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
