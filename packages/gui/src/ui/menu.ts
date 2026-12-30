import { shallowReactive } from 'vue';

export interface MenuItem {
  id: string;
  label: string;
  disabled?: boolean;
  // Why it is disabled.
  reason?: string | undefined;
  // A second pick confirms it.
  confirm?: string;
  run: () => unknown;
}

export interface MenuRequest {
  items: MenuItem[];
  x: number;
  y: number;
  // What was asked about: a menu asked for in a modal dialog must live inside it.
  target: Element;
}

interface MenuState {
  items: MenuItem[];
  x: number;
  y: number;
  container: Element | null;
  active: number;
  armed: string | null;
}

const state = shallowReactive<MenuState>({
  items: [],
  x: 0,
  y: 0,
  container: null,
  active: -1,
  armed: null,
});

const usable = (item: MenuItem | undefined): boolean => !!item && !item.disabled;

// The one menu of the app. It never takes the focus, so a field keeps its selection and vim its mode.
export const menu = {
  state,
  open({ items, x, y, target }: MenuRequest): void {
    if (items.length === 0) return menu.close();
    Object.assign(state, {
      items,
      x,
      y,
      container: target.closest('dialog') ?? target.ownerDocument.body,
      active: items.findIndex(usable),
      armed: null,
    });
  },
  close(): void {
    Object.assign(state, { items: [], container: null, armed: null });
  },
  move(step: 1 | -1, from = state.active): void {
    const count = state.items.length;
    for (let tried = 1; tried <= count; tried++) {
      const index = (((from + step * tried) % count) + count) % count;
      if (usable(state.items[index])) {
        state.active = index;
        return;
      }
    }
  },
  pick(item: MenuItem | undefined = state.items[state.active]): void {
    if (!item || item.disabled) return;
    if (item.confirm && state.armed !== item.id) {
      state.armed = item.id;
      return;
    }
    menu.close();
    void item.run();
  },
};
