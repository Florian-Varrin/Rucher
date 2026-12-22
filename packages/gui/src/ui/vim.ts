import { reactive } from 'vue';

export const VIM_KEY = 'rucher.gui.vim';

export interface VimStore {
  on: boolean;
  toggle(): void;
}

export function createVim(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined): VimStore {
  const store = reactive<VimStore>({
    on: storage?.getItem(VIM_KEY) === 'on',
    toggle() {
      store.on = !store.on;
      storage?.setItem(VIM_KEY, store.on ? 'on' : 'off');
    },
  });
  return store;
}

export const vimStore = createVim(globalThis.localStorage);
