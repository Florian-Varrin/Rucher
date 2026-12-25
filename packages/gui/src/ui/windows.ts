import type { InjectionKey, Ref } from 'vue';
import type { Launcher } from '../launch/store.ts';
import type { Modal } from '../modal/store.ts';

// What is open over the app. An agent's thread is read in `modal`, so that one does not cover it.
export interface OpenWindows {
  modal(): boolean;
  other(): boolean;
}

export const OPEN_WINDOWS: InjectionKey<OpenWindows> = Symbol('open-windows');

export function openWindows(
  modal: Pick<Modal, 'state'>,
  palette: Ref<boolean>,
  launcher: Pick<Launcher, 'state'>,
  references: () => boolean,
): OpenWindows {
  return {
    modal: () => modal.state.view !== null,
    other: () => palette.value || launcher.state.session !== null || references(),
  };
}
