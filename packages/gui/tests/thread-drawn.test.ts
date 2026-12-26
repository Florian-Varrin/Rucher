// @vitest-environment happy-dom
import { createApp, h, nextTick, reactive, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';
import { TAIL } from '../src/chat/drawn.ts';
import { threadFolds } from '../src/chat/folds.ts';
import { createSeen, localSeenStore } from '../src/chat/seen.ts';
import { createChat, threadKey } from '../src/chat/store.ts';
import { applyJob, loadHistory, newThread, type Thread } from '../src/chat/thread.ts';
import ThreadPane from '../src/chat/ThreadPane.vue';
import { createDesk } from '../src/desk/store.ts';
import type { Platform } from '../src/platform/index.ts';

let VIEW = 500;
const ROW = 50;

const platform: Platform = {
  id: 'web',
  connect: () => Promise.reject(new Error('no server')),
  startServer: () => Promise.resolve(),
  notify: () => {},
};

const cleanups: (() => void)[] = [];
let spacerSeen = () => {};

const isThread = (element: Element): boolean => element.classList.contains('thread');
const heightOf = (element: Element): number => {
  if (element.classList.contains('spacer'))
    return Number.parseFloat((element as HTMLElement).style.height);
  // A job's unfolded block grows its row by a line each.
  return element.classList.contains('row') ? ROW + element.querySelectorAll('li').length * 20 : 0;
};
const contentOf = (thread: Element): number =>
  [...thread.children].reduce((total, child) => total + heightOf(child), 0);

// A thread whose rows are 50px each, one under the other. Nothing here anchors the scroll: what
// stays put is held by the pane, as in a webview without `overflow-anchor`.
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(seen: (entries: { isIntersecting: boolean }[]) => void) {
        spacerSeen = () => seen([{ isIntersecting: true }]);
      }
      observe(): void {}
      disconnect(): void {}
    },
  );
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const scrolled = new WeakMap<Element, number>();
  const clamped = (element: Element, top: number) =>
    Math.max(0, Math.min(top, contentOf(element) - VIEW));
  const prototype = HTMLElement.prototype;
  vi.spyOn(prototype, 'clientHeight', 'get').mockReturnValue(VIEW);
  vi.spyOn(prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return contentOf(this);
  });
  vi.spyOn(prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return heightOf(this);
  });
  vi.spyOn(prototype, 'scrollTop', 'get').mockImplementation(function (this: HTMLElement) {
    return clamped(this, scrolled.get(this) ?? 0);
  });
  vi.spyOn(prototype, 'scrollTop', 'set').mockImplementation(function (
    this: HTMLElement,
    top: number,
  ) {
    scrolled.set(this, clamped(this, top));
  });
  vi.spyOn(prototype, 'scrollTo').mockImplementation(function (
    this: HTMLElement,
    options?: ScrollToOptions | number,
  ) {
    scrolled.set(this, clamped(this, (options as ScrollToOptions).top ?? 0));
  });
  vi.spyOn(prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (isThread(this)) return new DOMRect(0, 0, 800, VIEW);
    const parent = this.parentElement;
    const row = this.matches('li:not(.row)') ? this.closest<HTMLElement>('.row') : null;
    if (row) {
      const index = [...row.querySelectorAll('li')].indexOf(this as HTMLLIElement);
      return new DOMRect(0, row.getBoundingClientRect().top + ROW + index * 20, 800, 20);
    }
    if (!parent || !isThread(parent)) return new DOMRect();
    const before = [...parent.children].slice(0, [...parent.children].indexOf(this));
    const top = before.reduce((total, child) => total + heightOf(child), 0) - parent.scrollTop;
    return new DOMRect(0, top, 800, heightOf(this));
  });
});
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const at = (index: number) => new Date(Date.UTC(2026, 0, 1, 10, 0, index)).toISOString();

function filled(name: string, count: number): Thread {
  const thread = reactive(newThread('full'));
  loadHistory(thread, {
    messages: Array.from({ length: count }, (_, index) => ({
      id: `${name}${index}`,
      role: 'assistant' as const,
      text: `${name} ${index}`,
      at: at(index),
      context: [],
    })),
    start: 0,
    total: count,
  });
  return thread;
}

function arrive(thread: Thread, id: string, index: number): void {
  thread.items.push({
    kind: 'message',
    id,
    role: 'assistant',
    text: id,
    streaming: false,
    reasoning: null,
    at: at(index),
  });
}

async function pane(seenAt?: number, count = 100) {
  const chat = createChat(createSeen(localSeenStore(undefined)));
  if (seenAt !== undefined) chat.seen.mark('s1', { id: null, at: at(seenAt) });
  const threads = { s1: filled('a', count), s2: filled('b', count) };
  const current = ref<'s1' | 's2'>('s1');
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp({
    render: () =>
      h(ThreadPane, {
        desk: createDesk(platform),
        chat,
        target: { session: current.value, agent: null },
        thread: threads[current.value],
        targetName: 'cache',
        agent: false,
        interactive: true,
        served: true,
        running: false,
        permissions: [],
        compacting: false,
      }),
  });
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  const wait = async () => {
    await vi.advanceTimersByTimeAsync(500);
    await nextTick();
  };
  await wait();
  const thread = () => host.querySelector<HTMLElement>('[data-testid="thread"]')!;
  const rows = () => [...thread().querySelectorAll<HTMLElement>(':scope > .row')];
  const ids = () => rows().map((row) => row.dataset.id);
  const scroll = async (top: number) => {
    thread().scrollTop = top;
    thread().dispatchEvent(new Event('scroll'));
    await nextTick();
  };
  const show = async (session: 's1' | 's2') => {
    current.value = session;
    await wait();
  };
  const inView = () => rows().find((row) => row.getBoundingClientRect().bottom > 0)!;
  return { threads, thread, rows, ids, scroll, show, inView, wait, host, chat };
}

describe.each([500, 2000])('in a view %ipx high', (height) => {
  beforeEach(() => {
    VIEW = height;
  });

  test('a thread opens with its end drawn and the rest in the spacer', async () => {
    const view = await pane();
    const drawn = view.ids();
    expect(drawn.length).toBeLessThan(100);
    expect(drawn.length).toBeGreaterThanOrEqual(TAIL);
    expect(drawn.at(-1)).toBe('a99');
    expect(view.host.querySelector('[data-testid="thread-spacer"]')!.textContent).toContain(
      `${100 - drawn.length} earlier rows`,
    );
    expect(view.thread().scrollHeight).toBe(100 * ROW);
    expect(view.thread().scrollTop).toBe(100 * ROW - VIEW);
  });

  test('scrolling up draws earlier rows without moving what is read', async () => {
    const view = await pane();
    const first = view.ids()[0]!;
    const drawn = view.ids().length;
    await view.scroll((100 - drawn) * ROW);
    const read = view.inView();
    const top = read.getBoundingClientRect().top;
    spacerSeen();
    await view.wait();
    expect(view.ids().length).toBeGreaterThan(drawn);
    expect(view.ids().at(-1)).toBe('a99');
    expect(read.dataset.id).toBe(first);
    expect(read.getBoundingClientRect().top).toBe(top);
  });

  test('going to the start draws it, and to the end draws the end', async () => {
    const view = await pane();
    view.thread().dispatchEvent(new Event('jump-start'));
    await view.wait();
    expect(view.ids()).toHaveLength(100);
    expect(view.thread().scrollTop).toBe(0);
    view.thread().dispatchEvent(new Event('jump-end'));
    await view.wait();
    expect(view.thread().scrollTop).toBe(100 * ROW - VIEW);
  });

  test('each thread is found again where it was left', async () => {
    const view = await pane();
    view.thread().dispatchEvent(new Event('jump-start'));
    await view.wait();
    await view.scroll(20 * ROW + 10);
    await view.show('s2');
    expect(view.ids().at(-1)).toBe('b99');
    expect(view.thread().scrollTop).toBe(100 * ROW - VIEW);

    await view.show('s1');
    expect(view.inView().dataset.id).toBe('a20');
    expect(view.inView().getBoundingClientRect().top).toBe(-10);
    expect(view.ids().at(-1)).toBe('a99');

    // Left at its end, it opens at its end.
    await view.show('s2');
    expect(view.thread().scrollTop).toBe(100 * ROW - VIEW);
  });

  test('what arrives while a thread is away is there on return', async () => {
    const view = await pane();
    await view.show('s2');
    for (let index = 100; index < 140; index++) arrive(view.threads.s1, `late${index}`, index);
    await view.show('s1');
    expect(view.ids().at(-1)).toBe('late139');
    expect(view.thread().scrollTop).toBe(140 * ROW - VIEW);
    expect(view.ids().length).toBeLessThan(140);
  });

  test('a thread read above its end keeps its place as text arrives behind', async () => {
    const view = await pane();
    await view.scroll(100 * ROW - VIEW - 200);
    const read = view.inView().dataset.id;
    await view.show('s2');
    arrive(view.threads.s1, 'late', 100);
    await view.show('s1');
    expect(view.inView().dataset.id).toBe(read);
    expect(view.ids().at(-1)).toBe('late');
  });

  test('the new messages above what is drawn are reached by the button', async () => {
    const view = await pane(10);
    await view.scroll(view.thread().scrollTop);
    const button = view.host.querySelector<HTMLButtonElement>('[data-testid="new-jump"]')!;
    expect(view.ids()).not.toContain('a11');
    button.click();
    await view.wait();
    const marker = view.host.querySelector('[data-testid="new-marker"]')!;
    expect(marker.nextElementSibling!.getAttribute('data-id')).toBe('a11');
  });

  test('rows are drawn above a jump while the rest below is still to come', async () => {
    const view = await pane(200, 600);
    await view.scroll(view.thread().scrollTop);
    view.host.querySelector<HTMLButtonElement>('[data-testid="new-jump"]')!.click();
    await nextTick();
    await nextTick();
    expect(view.ids().at(-1)).not.toBe('a599');
    const first = Number(view.ids()[0]!.slice(1));
    await view.scroll(view.thread().scrollTop - 1000);
    spacerSeen();
    await view.wait();
    expect(Number(view.ids()[0]!.slice(1))).toBeLessThan(first);
    expect(view.ids().at(-1)).toBe('a599');
    expect(view.inView().getBoundingClientRect().top).toBeLessThanOrEqual(0);
  });

  test('what arrived while a thread was away is not seen before it is shown', async () => {
    const view = await pane();
    await view.scroll(view.thread().scrollTop);
    expect(view.chat.seen.last('s1')!.id).toBe('a99');
    await view.scroll(20 * ROW);
    spacerSeen();
    await view.wait();
    await view.scroll(20 * ROW);
    await view.show('s2');
    arrive(view.threads.s1, 'late', 100);
    await view.show('s1');
    expect(view.ids()).toContain('late');
    expect(view.chat.seen.last('s1')!.id).toBe('a99');
  });

  test('a jump and a kept place far up are reached in any view', async () => {
    const view = await pane(undefined, 300);
    view.thread().dispatchEvent(new Event('jump-start'));
    await view.wait();
    expect(view.thread().scrollTop).toBe(0);
    expect(view.inView().dataset.id).toBe('a0');

    await view.scroll(50 * ROW);
    await view.show('s2');
    await view.show('s1');
    expect(view.inView().dataset.id).toBe('a50');
    expect(view.inView().getBoundingClientRect().top).toBe(0);
  });

  test('the new messages are put under the top of any view', async () => {
    const view = await pane(100, 300);
    await view.scroll(view.thread().scrollTop);
    view.host.querySelector<HTMLButtonElement>('[data-testid="new-jump"]')!.click();
    await view.wait();
    const marker = view.host.querySelector('[data-testid="new-marker"]')!;
    const row = marker.nextElementSibling!;
    expect(row.getAttribute('data-id')).toBe('a101');
    expect(row.getBoundingClientRect().top).toBe(40);
  });

  test.each([31, 45, 60])('a thread of %i rows is read out again once drawn', async (count) => {
    const view = await pane(undefined, count);
    expect(view.thread().getAttribute('aria-live')).toBe('polite');
  });
});

const block = (lines: number, launched: number) => ({
  id: 'job-1',
  job: 1,
  title: 'Cache',
  text: `${lines} moves`,
  at: at(launched),
  events: [],
  block: {
    head: `${lines} moves`,
    groups: [
      {
        key: 's1',
        title: 's1',
        lines: Array.from({ length: lines }, (_, index) => ({
          id: `move-${index}`,
          text: `move ${index}`,
          at: at(launched),
        })),
      },
    ],
  },
});

// Launched above the rows drawn at the end, and among them.
test.each([
  ['drawn', 75],
  ['not drawn', 10],
])('a block %s that grows above what is read moves nothing', async (_, launched) => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
  VIEW = 500;
  threadFolds(threadKey({ session: 's1', agent: null })).add('job:job-1');
  const view = await pane();
  applyJob(view.threads.s1, block(1, launched));
  await view.wait();
  await view.scroll(view.thread().scrollTop - 200);
  const read = view.inView();
  const top = read.getBoundingClientRect().top;
  expect(view.ids()).toContain(launched === 75 ? 'job-1' : 'a99');
  expect(view.ids().includes('job-1')).toBe(launched === 75);

  applyJob(view.threads.s1, block(6, launched));
  await view.wait();
  expect(read.getBoundingClientRect().top).toBe(top);
  if (launched === 75) {
    expect(view.thread().querySelectorAll('[data-id="job-1"] li')).toHaveLength(6);
  }
});

test('lines added to an earlier step do not move the line being read in a later one', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
  VIEW = 500;
  threadFolds(threadKey({ session: 's1', agent: null })).add('job:job-1');
  const view = await pane();
  const group = (key: string, lines: number) => ({
    key,
    title: key,
    lines: Array.from({ length: lines }, (_, index) => ({
      id: `${key}-${index}`,
      text: `${key} ${index}`,
      at: at(95),
    })),
  });
  const shown = (first: number) => {
    const line = block(0, 95);
    return { ...line, block: { head: `${first}`, groups: [group('s1', first), group('r2', 40)] } };
  };
  applyJob(view.threads.s1, shown(3));
  await view.wait();
  const lines = () => [...view.thread().querySelectorAll<HTMLElement>('[data-id="job-1"] li')];
  const read = lines()[10]!;
  await view.scroll(view.thread().scrollTop + read.getBoundingClientRect().top);
  expect(view.inView().dataset.id).toBe('job-1');
  const top = read.getBoundingClientRect().top;
  applyJob(view.threads.s1, shown(8));
  await view.wait();
  expect(lines()).toHaveLength(48);
  expect(read.getBoundingClientRect().top).toBe(top);
});
