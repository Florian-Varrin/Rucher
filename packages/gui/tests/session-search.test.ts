// @vitest-environment happy-dom
import { memoryTransportPair } from '@rucher/protocol';
import { expect, test } from 'vite-plus/test';
import { createApp, h, nextTick, ref, vShow, withDirectives } from 'vue';
import { createChat } from '../src/chat/store.ts';
import { createDesk } from '../src/desk/store.ts';
import { createLayout } from '../src/layout/layout.ts';
import type { Platform } from '../src/platform/index.ts';
import { COMMANDS, dispatch, isTyping, listed } from '../src/shell/commands.ts';
import { createHost, type HostContext } from '../src/shell/host.ts';
import Tree from '../src/tree/Tree.vue';
import { serveMock } from '../src/mock/server.ts';

const platform: Platform = {
  id: 'web',
  connect() {
    const [client, server] = memoryTransportPair();
    serveMock(server);
    return Promise.resolve(client);
  },
  startServer: () => Promise.resolve(),
  notify: () => {},
};

async function app(active: string | null = 'shop') {
  const desk = createDesk(platform);
  await desk.start();
  const layout = createLayout(undefined);
  const tree = ref<InstanceType<typeof Tree> | null>(null);
  const root = document.body.appendChild(document.createElement('div'));
  const view = createApp({
    render: () =>
      withDirectives(
        h('div', [h(Tree, { ref: tree, desk, chat: createChat(), workspace: 'shop' })]),
        [[vShow, !layout.hidden.left]],
      ),
  });
  view.mount(root);
  const { host } = createHost({
    desk,
    layout,
    workspaces: { active: { value: active } },
    tree: () => tree.value,
  } as unknown as HostContext);
  const press = async (target: Element, modal = false, repeat = false) => {
    const event = new KeyboardEvent('keydown', {
      key: 'f',
      code: 'KeyF',
      ctrlKey: true,
      repeat,
      bubbles: true,
      cancelable: true,
    });
    const listen = () => dispatch(COMMANDS, event, host, { typing: isTyping(event.target), modal });
    target.addEventListener('keydown', listen, { once: true });
    target.dispatchEvent(event);
    await nextTick();
    return event.defaultPrevented;
  };
  const search = () => root.querySelector<HTMLInputElement>('[data-testid="tree-filter"]')!;
  const close = () => {
    view.unmount();
    root.remove();
    desk.stop();
  };
  return { host, layout, press, search, close };
}

test('Ctrl+F focuses the session search and selects what it holds', async () => {
  const { press, search, close } = await app();
  search().value = 'cache';
  expect(await press(document.body)).toBe(true);
  expect(document.activeElement).toBe(search());
  expect([search().selectionStart, search().selectionEnd]).toEqual([0, 5]);
  close();
});

test('Ctrl+F shows a hidden sessions panel first', async () => {
  const { layout, press, search, close } = await app();
  layout.hidden.left = true;
  await nextTick();
  expect(await press(document.body)).toBe(true);
  expect(layout.hidden.left).toBe(false);
  expect(document.activeElement).toBe(search());
  close();
});

test('Ctrl+F is left to a field, and does nothing under a window', async () => {
  const { layout, press, search, close } = await app();
  layout.hidden.left = true;
  const field = document.body.appendChild(document.createElement('textarea'));
  field.focus();
  expect(await press(field)).toBe(false);
  expect(await press(document.body, true)).toBe(false);
  expect(layout.hidden.left).toBe(true);
  expect(document.activeElement).not.toBe(search());
  field.remove();
  close();
});

test('a held Ctrl+F stays ours on the search it focused', async () => {
  const { press, search, close } = await app();
  await press(document.body);
  expect(await press(search(), false, true)).toBe(true);
  expect(await press(search())).toBe(false);
  close();
});

test('without an open workspace Ctrl+F is left to the browser and not listed', async () => {
  const { host, layout, press, close } = await app(null);
  layout.hidden.left = true;
  expect(await press(document.body)).toBe(false);
  expect(layout.hidden.left).toBe(true);
  const search = COMMANDS.filter((command) => command.id === 'search');
  expect(listed(search, host)).toEqual([]);
  close();
});
