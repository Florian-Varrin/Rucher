// @vitest-environment happy-dom
import { createApp, h, nextTick, reactive, ref } from 'vue';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { createSeen, localSeenStore } from '../src/chat/seen.ts';
import { createChat } from '../src/chat/store.ts';
import { loadHistory, newThread } from '../src/chat/thread.ts';
import ThreadPane from '../src/chat/ThreadPane.vue';
import { FADE_AFTER_MS, FADE_MS } from '../src/chat/unread.ts';
import { createDesk } from '../src/desk/store.ts';
import type { Platform } from '../src/platform/index.ts';
import { createLauncher } from '../src/launch/store.ts';
import { createModal } from '../src/modal/store.ts';
import { OPEN_WINDOWS, openWindows } from '../src/ui/windows.ts';

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();

const platform: Platform = {
  id: 'web',
  connect: () => Promise.reject(new Error('no server')),
  startServer: () => Promise.resolve(),
  notify: () => {},
};

const cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  // No layout here: a thread with a height, its rows and separator all at its top.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
});
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function pane(agent: boolean) {
  const chat = createChat(createSeen(localSeenStore(undefined)));
  chat.seen.mark(agent ? 's1/plan' : 's1', { id: null, at: at(1) });
  const thread = reactive(newThread('full'));
  const reply = (minute: number) => ({
    id: `h${minute}`,
    role: 'assistant' as const,
    text: `reply ${minute}`,
    at: at(minute),
    context: [],
  });
  loadHistory(thread, { messages: [reply(1), reply(2)], start: 0, total: 2 });
  const modal = ref(false);
  const other = ref(false);
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp({
    render: () =>
      h(ThreadPane, {
        desk: createDesk(platform),
        chat,
        target: { session: 's1', agent: agent ? 'plan' : null },
        thread,
        targetName: 'cache',
        agent,
        interactive: true,
        served: true,
        running: false,
        permissions: [],
        compacting: false,
      }),
  });
  app.provide(OPEN_WINDOWS, { modal: () => modal.value, other: () => other.value });
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  const wait = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await nextTick();
  };
  await wait(0);
  const shown = () => host.querySelector('[data-testid="new-marker"]') !== null;
  return { modal, other, wait, shown };
}

test('a window over the thread holds the delay, closing it starts it from zero', async () => {
  for (const window of ['modal', 'other'] as const) {
    const view = await pane(false);
    await view.wait(2000);
    view[window].value = true;
    await view.wait(FADE_AFTER_MS * 10);
    expect(view.shown()).toBe(true);
    view[window].value = false;
    await view.wait(FADE_AFTER_MS - 1);
    expect(view.shown()).toBe(true);
    await view.wait(1 + FADE_MS);
    expect(view.shown()).toBe(false);
  }
});

test("an agent's thread is not covered by the window it is read in, only by another", async () => {
  const view = await pane(true);
  view.modal.value = true;
  view.other.value = true;
  await view.wait(FADE_AFTER_MS * 10);
  expect(view.shown()).toBe(true);
  view.other.value = false;
  await view.wait(FADE_AFTER_MS + FADE_MS);
  expect(view.shown()).toBe(false);
});

test("each of the app's windows is reported open", () => {
  const modal = createModal();
  const palette = ref(false);
  const launcher = createLauncher();
  const references = ref(false);
  const windows = openWindows(modal, palette, launcher, () => references.value);
  const open = () => [windows.modal(), windows.other()];
  expect(open()).toEqual([false, false]);

  modal.open({ type: 'report', session: 's1', agent: 'plan' });
  expect(open()).toEqual([true, false]);
  modal.close();

  for (const window of [palette, references]) {
    window.value = true;
    expect(open()).toEqual([false, true]);
    window.value = false;
  }
  void launcher.open('s1', null);
  expect(open()).toEqual([false, true]);
  launcher.close();
  expect(open()).toEqual([false, false]);
});
