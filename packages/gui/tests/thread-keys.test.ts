// @vitest-environment happy-dom
import type { Client, MethodResult } from '@rucher/protocol';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { createApp, h, nextTick, ref } from 'vue';
import Composer from '../src/chat/Composer.vue';
import { createChat } from '../src/chat/store.ts';
import ThreadPane from '../src/chat/ThreadPane.vue';
import { createDesk } from '../src/desk/store.ts';
import { pageHistory } from '../src/mock/history.ts';
import type { Platform } from '../src/platform/index.ts';
import { COMMANDS, dispatch, isTyping, keysOf } from '../src/shell/commands.ts';
import { createHost, type HostContext } from '../src/shell/host.ts';
import { host as fakeHost } from './command-host.ts';

type Entry = MethodResult<'chat.history'>['messages'][number];

const platform: Platform = {
  id: 'web',
  connect: () => Promise.reject(new Error('no server')),
  startServer: () => Promise.resolve(),
  notify: () => {},
};

// What one page holds here, to need several of them.
const PAGE = 50;

const cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  // No layout here: the spacer is far above the view, so nothing loads unasked.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const top = this.classList.contains('spacer') ? -10_000 : 0;
    return { top, bottom: top, left: 0, right: 0, width: 0, height: 0 } as DOMRect;
  });
});
afterEach(() => {
  // Ends a first press left waiting.
  press('x');
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

function element<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  parent: Element = document.body,
): HTMLElementTagNameMap[Tag] {
  return parent.appendChild(document.createElement(tag));
}

// The app's own listener, as far as the registry goes.
function press(
  key: string,
  { on = document.body as Element, commandHost = fakeHost(), ...init } = {} as {
    on?: Element;
    commandHost?: ReturnType<typeof fakeHost>;
    repeat?: boolean;
    ctrlKey?: boolean;
  },
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    code: `Key${key.toUpperCase()}`,
    shiftKey: key.length === 1 && key !== key.toLowerCase(),
    bubbles: true,
    cancelable: true,
    ...init,
  });
  const listen = () =>
    dispatch(COMMANDS, event, commandHost, {
      typing: isTyping(event.target) || on.closest('[data-testid="item-dock"]') !== null,
      modal: document.querySelector('dialog[open]') !== null,
    });
  on.addEventListener('keydown', listen, { once: true });
  on.dispatchEvent(event);
  return event;
}

const jumps = (calls: string[]) => calls.filter((call) => call.startsWith('jump-'));

test('gg is two presses within half a second, G one', () => {
  const commandHost = fakeHost();
  const g = () => press('g', { commandHost });
  g();
  expect(jumps(commandHost.calls)).toEqual([]);
  vi.advanceTimersByTime(400);
  g();
  expect(jumps(commandHost.calls)).toEqual(['jump-start']);
  press('G', { commandHost });
  expect(jumps(commandHost.calls)).toEqual(['jump-start', 'jump-end']);
});

test('g alone does nothing: too late, another key in between, or the key held', () => {
  const commandHost = fakeHost();
  const g = (init = {}) => press('g', { commandHost, ...init });
  g();
  vi.advanceTimersByTime(600);
  g();
  press('x', { commandHost });
  g();
  press('k', { commandHost, ctrlKey: true });
  g();
  g({ repeat: true });
  expect(jumps(commandHost.calls)).toEqual([]);
});

test('every field types g and G', async () => {
  const commandHost = fakeHost();
  const composer = (vim: boolean) => {
    const root = element('div');
    const app = createApp(Composer, {
      modelValue: '',
      images: [],
      vim,
      placeholder: '',
      label: 'Message',
      claim: () => null,
    });
    app.mount(root);
    cleanups.push(() => app.unmount());
    return root.querySelector('.cm-content')!;
  };
  const search = element('input');
  search.type = 'search';
  const fields = [composer(false), composer(true), search, element('textarea')];
  await nextTick();
  for (const field of fields) {
    for (const key of ['g', 'g', 'G']) press(key, { on: field, commandHost });
  }
  expect(jumps(commandHost.calls)).toEqual([]);
});

test('on the item card, both keys are the card’s', () => {
  const commandHost = fakeHost();
  const card = element('section');
  card.dataset.testid = 'item-dock';
  for (const key of ['g', 'g', 'G']) press(key, { on: card, commandHost });
  expect(jumps(commandHost.calls)).toEqual([]);
});

test('the palette lists both with their keys', () => {
  const keys = COMMANDS.filter((command) => command.id.startsWith('thread-')).map(keysOf);
  expect(keys).toEqual(['G G', 'Shift+G']);
});

const conversation = (count: number): Entry[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `h${index}`,
    role: 'assistant' as const,
    text: `reply ${index}`,
    at: null,
    context: [],
  }));

// A server paging a conversation; `hold` keeps the next pages until released, `fail` refuses them.
function pagedClient(entries: Entry[]) {
  const server = {
    pages: 0,
    held: false,
    failing: false,
    stuck: false,
    release: () => {},
    client: undefined as unknown as Client,
  };
  server.client = {
    async request(method: string, params: Record<string, unknown>) {
      if (method !== 'chat.history') throw new Error(method);
      const page = pageHistory(entries, {
        limit: Math.min(PAGE, params.limit as number),
        ...(params.before === undefined ? {} : { before: params.before as string }),
      });
      if (params.before === undefined) return page;
      server.pages++;
      if (server.held) await new Promise<void>((resolve) => (server.release = resolve));
      if (server.failing) throw new Error('page refused');
      return server.stuck ? { ...page, messages: [], start: params.start } : page;
    },
    on: () => () => {},
    onClose() {},
    close() {},
    isClosed: false,
  } as unknown as Client;
  return server;
}

async function pane(count = 4 * PAGE, within: Element = document.body) {
  const server = pagedClient(conversation(count));
  const chat = createChat();
  chat.attach(server.client);
  const target = { session: 's1', agent: null };
  await chat.open(target);
  const thread = chat.thread(target);
  const view = ref<InstanceType<typeof ThreadPane> | null>(null);
  const root = element('div', within);
  const app = createApp({
    render: () =>
      h(ThreadPane, {
        ref: view,
        desk: createDesk(platform),
        chat,
        target,
        thread,
        targetName: 'cache',
        agent: false,
        interactive: true,
        served: true,
        running: false,
        permissions: [],
        compacting: false,
      }),
  });
  app.mount(root);
  cleanups.push(() => app.unmount());
  const wait = async () => {
    await vi.advanceTimersByTimeAsync(120);
    await nextTick();
  };
  await wait();
  const scroller = root.querySelector<HTMLElement>('[data-testid="thread"]')!;
  let height = 5000;
  Object.defineProperty(scroller, 'scrollHeight', { get: () => height });
  Object.defineProperty(scroller, 'clientHeight', { get: () => 500 });
  scroller.scrollTo = ((options: ScrollToOptions) => {
    scroller.scrollTop = options.top! - 500;
  }) as typeof scroller.scrollTo;
  scroller.scrollTop = 4500;
  const { host } = createHost({ desk: { state: {} } } as unknown as HostContext);
  const keys = async (...names: string[]) => {
    for (const name of names) press(name, { commandHost: host as ReturnType<typeof fakeHost> });
    await wait();
  };
  const going = () => root.querySelector('[data-testid="thread-rewinding"]') !== null;
  const grow = () => (height += 100);
  return { server, thread, scroller, view, keys, wait, going, grow };
}

test('gg loads every older page, one after the other, then shows the first message', async () => {
  const { server, thread, scroller, keys, going } = await pane();
  await keys('g', 'g');
  expect(thread.start).toBe(0);
  expect(server.pages).toBe(3);
  expect(scroller.scrollTop).toBe(0);
  expect(going()).toBe(false);
  expect(scroller.querySelector('.row')!.textContent).toContain('reply 0');
});

test('gg holds the view while pages load, and G goes back to the end', async () => {
  const { server, scroller, keys, wait, going, grow } = await pane();
  server.held = true;
  await keys('g', 'g');
  expect(going()).toBe(true);
  expect(scroller.scrollTop).toBe(4500);
  await keys('G');
  expect(going()).toBe(false);
  grow();
  server.held = false;
  server.release();
  await wait();
  expect(server.pages).toBe(1);
  expect(scroller.scrollTop).not.toBe(0);
});

test('a second gg or a move in the thread ends the loading where it is', async () => {
  const moves = [
    (view: { keys: (...names: string[]) => Promise<void> }) => view.keys('g', 'g'),
    (view: { scroller: HTMLElement }) => view.scroller.dispatchEvent(new WheelEvent('wheel')),
    (view: { scroller: HTMLElement }) => view.scroller.dispatchEvent(new Event('pointerdown')),
    () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp' })),
  ];
  for (const move of moves) {
    const view = await pane();
    view.server.held = true;
    await view.keys('g', 'g');
    await move(view);
    view.server.held = false;
    view.server.release();
    await view.wait();
    expect(view.server.pages).toBe(1);
    expect(view.thread.start).toBe(2 * PAGE);
    expect(view.scroller.scrollTop).toBe(4500);
    expect(view.going()).toBe(false);
    cleanups.splice(0).forEach((cleanup) => cleanup());
    document.body.innerHTML = '';
  }
});

test('a failed page ends it with the error', async () => {
  const { server, thread, scroller, keys, going } = await pane();
  server.failing = true;
  await keys('g', 'g');
  expect(server.pages).toBe(1);
  expect(going()).toBe(false);
  expect(scroller.scrollTop).toBe(4500);
  expect(thread.items.at(-1)).toMatchObject({ text: 'page refused' });
});

test('a server with nothing more to give ends it', async () => {
  const { server, keys, wait, going } = await pane();
  server.stuck = true;
  await keys('g', 'g');
  await wait();
  expect(server.pages).toBe(1);
  expect(going()).toBe(false);
});

test('with a window open, the keys act on its thread', async () => {
  const behind = await pane();
  const dialog = element('dialog');
  dialog.setAttribute('open', '');
  const front = await pane(2 * PAGE, dialog);
  await front.keys('g', 'g');
  expect(front.thread.start).toBe(0);
  expect(behind.server.pages).toBe(0);
});
