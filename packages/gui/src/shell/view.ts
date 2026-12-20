import { reactive } from 'vue';

export type View = 'sessions' | 'editors' | 'config';

export const VIEWS: readonly View[] = ['sessions', 'editors', 'config'];

// Types & workflows and Config pick their scope themselves: the workspace tabs serve Sessions only.
export const showsWorkspaceTabs = (view: View): boolean => view === 'sessions';

export interface ViewState {
  readonly current: View;
  set(view: View): void;
  dispose(): void;
}

function fromHash(hash: string): View {
  const name = hash.replace(/^#\/?/, '');
  return VIEWS.find((view) => view === name) ?? 'sessions';
}

export function createView(target: Window = window): ViewState {
  const state = reactive({ current: fromHash(target.location.hash) as View });
  const onHash = (): void => {
    state.current = fromHash(target.location.hash);
  };
  target.addEventListener('hashchange', onHash);
  return {
    get current() {
      return state.current;
    },
    set(view) {
      state.current = view;
      target.location.hash = view === 'sessions' ? '' : view;
    },
    dispose: () => target.removeEventListener('hashchange', onHash),
  };
}
