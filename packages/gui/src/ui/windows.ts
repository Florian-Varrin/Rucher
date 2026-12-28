import type { InjectionKey, Ref } from 'vue';
import type { Launcher } from '../launch/store.ts';
import type { Modal } from '../modal/store.ts';

// What is open over the app. An agent's thread is read in `modal`, so that one does not cover it.
export interface OpenWindows {
  modal(): boolean;
  other(): boolean;
  // A window that takes what is dropped on the app for itself.
  takesDrops(): boolean;
}

export const OPEN_WINDOWS: InjectionKey<OpenWindows> = Symbol('open-windows');

export function openWindows(
  modal: Pick<Modal, 'state'>,
  palette: Ref<boolean>,
  launcher: Pick<Launcher, 'state'>,
  references: () => boolean,
  takesDrops: () => boolean = () => false,
): OpenWindows {
  return {
    modal: () => modal.state.view !== null,
    takesDrops,
    other: () => palette.value || launcher.state.session !== null || references(),
  };
}
