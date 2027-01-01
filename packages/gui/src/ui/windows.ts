import type { InjectionKey, Ref } from 'vue';
import type { Launcher } from '../launch/store.ts';
import type { Modal } from '../modal/store.ts';
import type { DropPoint } from '../platform/platform.ts';

// What is open over the app. An agent's thread is read in `modal`, so that one does not cover it.
export interface OpenWindows {
  modal(): boolean;
  other(): boolean;
  // Whether what is dropped there belongs to a window or a panel of its own.
  takesDrops(at?: DropPoint): boolean;
}

export const OPEN_WINDOWS: InjectionKey<OpenWindows> = Symbol('open-windows');

export function openWindows(
  modal: Pick<Modal, 'state'>,
  palette: Ref<boolean>,
  launcher: Pick<Launcher, 'state'>,
  references: () => boolean,
  settings: () => boolean = () => false,
  takesDrops: (at?: DropPoint) => boolean = () => false,
): OpenWindows {
  return {
    modal: () => modal.state.view !== null,
    takesDrops,
    other: () => palette.value || launcher.state.session !== null || references() || settings(),
  };
}
