import { reactive } from 'vue';
import type { VimMode } from '../chat/composer.ts';

export const VIM_KEY = 'rucher.gui.vim';

export interface VimStore {
  on: boolean;
  // What the focused composer last reported.
  mode: VimMode;
  toggle(): void;
}

export function createVim(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined): VimStore {
  const store = reactive<VimStore>({
    on: storage?.getItem(VIM_KEY) === 'on',
    mode: 'insert',
    toggle() {
      store.on = !store.on;
      storage?.setItem(VIM_KEY, store.on ? 'on' : 'off');
    },
  });
  return store;
}

export const vimStore = createVim(globalThis.localStorage);
