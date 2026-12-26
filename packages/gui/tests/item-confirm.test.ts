// @vitest-environment happy-dom
import type { PendingItem } from '@rucher/protocol';
import { createApp, nextTick } from 'vue';
import { expect, test } from 'vite-plus/test';
import { createChat } from '../src/chat/store.ts';
import ItemDock from '../src/item/ItemDock.vue';
import { createSeries } from '../src/item/store.ts';

const WHOLE = 'One agent gets all 3 steps of the plan, not one agent per step.';

const item: PendingItem = {
  id: 'agent:1',
  type: 'report',
  author: 'agent',
  agent: 'csv',
  job: null,
  title: 'csv finished',
  text: 't',
  note: null,
  options: [
    {
      id: 'next:promote:implement',
      label: 'Implement the whole plan with one agent',
      recommended: true,
      role: 'act',
      turn: false,
      ask: [],
      confirm: WHOLE,
    },
  ],
  freeText: null,
  detail: null,
  at: '2026-12-02T00:00:00.000Z',
};

function mount(shown: PendingItem) {
  const sent: object[] = [];
  const series = createSeries({
    desk: {
      request: (async (_: string, params: object) => {
        sent.push(params);
        return { line: null, next: null };
      }) as never,
      refresh: () => Promise.resolve(),
    },
    chat: { keepUnsent: async () => {} },
    items: () => [shown],
  });
  series.open('s1');
  const element = document.createElement('div');
  document.body.append(element);
  const app = createApp(ItemDock, {
    desk: { state: { runners: [], snapshot: null } },
    chat: createChat(),
    series,
    session: 's1',
    item: shown,
  });
  app.mount(element);
  const find = (id: string) => element.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  const close = () => {
    app.unmount();
    element.remove();
  };
  return { sent, find, close };
}

test('a choice to confirm sends nothing until it is confirmed', async () => {
  const { sent, find, close } = mount(item);

  expect(find('item-confirm')).toBeNull();
  find(`option-${item.options[0]!.id}`)!.click();
  await nextTick();
  expect(find('item-confirm')!.textContent).toBe(WHOLE);
  expect(sent).toEqual([]);

  find('ask-send')!.click();
  await nextTick();
  expect(sent).toMatchObject([{ item: 'agent:1', option: 'next:promote:implement' }]);
  close();
});

test('a choice the server says is unavailable sends nothing', async () => {
  const option = { ...item.options[0]!, confirm: undefined, unavailable: true };
  const { sent, find, close } = mount({ ...item, options: [option] });
  const button = find(`option-${option.id}`)!;

  expect(button.getAttribute('aria-disabled')).toBe('true');
  button.click();
  await nextTick();
  expect(sent).toEqual([]);
  close();
});
