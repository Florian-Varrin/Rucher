import { reactive } from 'vue';
import type { VimMode } from '../chat/composer.ts';

export const VIM_KEY = 'rucher.gui.vim';

export interface VimStore {
  on: boolean;
  // Of the focused text field, null when none has the focus.
  mode: VimMode | null;
  // null: `field` lost the focus.
  report(field: object, mode: VimMode | null): void;
  toggle(): void;
}

export function createVim(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined): VimStore {
  let focused: object | null = null;
  const store = reactive<VimStore>({
    on: storage?.getItem(VIM_KEY) === 'on',
    mode: null,
    report(field, mode) {
      if (mode === null && focused !== field) return;
      focused = mode === null ? null : field;
      store.mode = mode;
    },
    toggle() {
      store.on = !store.on;
      storage?.setItem(VIM_KEY, store.on ? 'on' : 'off');
    },
  });
  return store;
}

export const vimStore = createVim(globalThis.localStorage);
