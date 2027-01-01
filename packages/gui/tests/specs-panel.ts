import { createApp, h, nextTick, reactive } from 'vue';
import { createLayout } from '../src/layout/layout.ts';
import type { Platform } from '../src/platform/index.ts';
import type { SpecsAt } from '../src/shell/commands.ts';
import SpecEntry from '../src/specs/SpecEntry.vue';
import Specs from '../src/specs/Specs.vue';
import type { Specs as Store } from '../src/specs/store.ts';

export const noStorage = { getItem: () => null, setItem: () => {} } as unknown as Storage;

export function mountPanel(specs: Store, platform?: Platform) {
  const layout = createLayout(noStorage);
  const props = reactive({
    workspace: 'shop',
    offline: false,
    session: 'shop-cache' as string | null,
  });
  const element = document.body.appendChild(document.createElement('div'));
  const app = createApp({
    render: () => [
      h(Specs, {
        ref: 'view',
        specs,
        layout,
        ...props,
        canLaunch: true,
        ...(platform && { platform }),
      }),
      h(SpecEntry, { specs }),
    ],
  });
  const root = app.mount(element);
  const view = root.$refs.view as unknown as {
    open(at?: SpecsAt): Promise<void>;
    takesDrop(at?: { x: number; y: number }): boolean;
  };
  const testid = (name: string) => element.querySelector<HTMLElement>(`[data-testid="${name}"]`)!;
  return {
    layout,
    props,
    element,
    view,
    testid,
    focused: () => (document.activeElement as HTMLElement | null)?.dataset.testid,
    click: async (name: string) => {
      testid(name).click();
      await nextTick();
    },
    unmount: () => {
      app.unmount();
      element.remove();
    },
  };
}
