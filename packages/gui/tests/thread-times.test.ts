// @vitest-environment happy-dom
import { createApp, h, nextTick, reactive } from 'vue';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { createSeen, localSeenStore } from '../src/chat/seen.ts';
import { createChat } from '../src/chat/store.ts';
import {
  addContext,
  applyEvent,
  loadHistory,
  newThread,
  timeOf,
  workItems,
} from '../src/chat/thread.ts';
import ThreadPane from '../src/chat/ThreadPane.vue';
import { age, createTimes, spoken, stamp, TICK_MS, times, TIMES_KEY } from '../src/chat/times.ts';
import { createDesk } from '../src/desk/store.ts';
import type { Platform } from '../src/platform/index.ts';

const local = (dayOfMonth: number, hours: number, minutes: number, year = 2026): number =>
  new Date(year, 11, dayOfMonth, hours, minutes).getTime();
const iso = (time: number): string => new Date(time).toISOString();

const platform: Platform = {
  id: 'web',
  connect: () => Promise.reject(new Error('no server')),
  startServer: () => Promise.resolve(),
  notify: () => {},
};

const cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(local(26, 23, 30));
  times.now = Date.now();
});
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  if (times.shown) times.toggle();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('a stamp says the hour and the age, with the date when it is not today', () => {
  const now = local(26, 23, 30);
  expect(stamp(local(26, 21, 0), now)).toBe('21:00 · 2 h 30 ago');
  expect(stamp(local(26, 22, 30), now)).toBe('22:30 · 1 h ago');
  expect(stamp(local(26, 23, 25), now)).toBe('23:25 · 5 min ago');
  expect(stamp(local(25, 22, 56), now)).toBe('25 Dec 22:56 · 1 d ago');
  expect(stamp(local(26, 9, 5, 2025), now)).toBe('26 Dec 2025 09:05 · 365 d ago');
  expect(spoken(local(26, 9, 5))).toBe('26 Dec 2026, 09:05');
});

test('a new day or a clock set back gives no negative age', () => {
  expect(stamp(local(26, 23, 59), local(27, 0, 1))).toBe('26 Dec 23:59 · 2 min ago');
  expect(age(local(26, 23, 0), local(26, 22, 0))).toBe('just now');
  expect(stamp(local(27, 0, 10), local(26, 23, 0))).toBe('27 Dec 00:10 · just now');
});

test('one timer for every watcher, none while the page is hidden', () => {
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const turn = (state: string) => {
    page.visibilityState = state;
    page.dispatchEvent(new Event('visibilitychange'));
  };
  const clock = createTimes(undefined, () => page as unknown as Document);
  expect(vi.getTimerCount()).toBe(0);
  const first = clock.watch();
  const second = clock.watch();
  expect(vi.getTimerCount()).toBe(1);

  turn('hidden');
  expect(vi.getTimerCount()).toBe(0);
  const stale = clock.now;
  vi.advanceTimersByTime(3_600_000);
  expect(clock.now).toBe(stale);

  turn('visible');
  expect(clock.now).toBe(Date.now());
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(TICK_MS);
  expect(clock.now).toBe(Date.now());

  first();
  first();
  expect(vi.getTimerCount()).toBe(1);
  second();
  expect(vi.getTimerCount()).toBe(0);
});

test('showing every time is remembered', () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  createTimes(storage).toggle();
  expect(kept.get(TIMES_KEY)).toBe('on');
  const again = createTimes(storage);
  expect(again.shown).toBe(true);
  again.toggle();
  expect(createTimes(storage).shown).toBe(false);
});

test('every kind of row has its time, and none rather than a wrong one', () => {
  const thread = newThread('full');
  const tool = (id: string) => ({
    type: 'tool' as const,
    id,
    name: 'Read',
    line: 'reads',
    category: 'read' as const,
    raw: {},
    status: 'done' as const,
  });
  applyEvent(thread, { type: 'delta', session: 's1', messageId: 'm1', text: 'Hel' });
  expect(timeOf(thread.items[0]!)).toBeNull();

  applyEvent(thread, tool('c1') as never, iso(local(26, 10, 0)));
  applyEvent(thread, tool('c2') as never, iso(local(26, 10, 5)));
  addContext(thread, 'context-1', ['a line'], 'tool-result', 'm1', iso(local(26, 10, 6)));
  const [, work, context] = workItems(thread.items);
  expect(timeOf(work!)).toBe(local(26, 10, 5));
  expect(timeOf(context!)).toBe(local(26, 10, 6));
  // Times that are only shown leave the order and the unread marks alone.
  expect(thread.items.some((item) => 'at' in item && item.at)).toBe(false);

  const event = (at: number) => ({ id: `e${at}`, at: iso(at), agent: 'api', text: 'done' });
  expect(
    timeOf({
      kind: 'job',
      id: 'job-1',
      at: iso(local(26, 8, 0)),
      line: { id: 'job-1', events: [event(local(26, 9, 0))] } as never,
    }),
  ).toBe(local(26, 9, 0));
  expect(timeOf({ kind: 'reply', id: 'r1', at: '', line: {} as never })).toBeNull();
});

test('a message that waited says when it was sent, live and from the history', () => {
  const thread = newThread('full');
  const queued = {
    type: 'queued' as const,
    session: 's1',
    messageId: 'q1',
    text: 'go on',
    at: iso(local(26, 10, 0)),
    state: 'queued' as const,
  };
  applyEvent(thread, queued, iso(local(26, 10, 0)));
  const read = { type: 'message' as const, session: 's1', messageId: 'q1', text: 'go on' };
  applyEvent(thread, { ...read, role: 'user' }, iso(local(26, 10, 20)));
  expect(timeOf(thread.items[0]!)).toBe(local(26, 10, 0));
  // The order and the unread marks still go by the time it was read.
  expect(thread.items[0]).toMatchObject({ at: iso(local(26, 10, 20)) });

  const again = newThread('full');
  const entry = { id: 'q1', role: 'user' as const, text: 'go on', context: [] };
  loadHistory(again, {
    messages: [{ ...entry, at: iso(local(26, 10, 20)), sentAt: iso(local(26, 10, 0)) }],
    start: 0,
    total: 1,
  });
  expect(timeOf(again.items[0]!)).toBe(local(26, 10, 0));
});

test('a thought keeps its own time when its answer comes later', () => {
  const thread = newThread('full');
  const of = { session: 's1', messageId: 'm1' };
  applyEvent(thread, { type: 'reasoning', ...of, text: 'hm' }, iso(local(26, 10, 0)));
  const answer = { type: 'message' as const, ...of, role: 'assistant' as const, text: 'Done.' };
  applyEvent(thread, answer, iso(local(26, 10, 3)));
  const [work, message] = workItems(thread.items);
  expect(timeOf(work!)).toBe(local(26, 10, 0));
  expect(timeOf(message!)).toBe(local(26, 10, 3));
});

async function pane(last: number | undefined) {
  const thread = reactive(newThread('full'));
  const reply = (id: string, at?: number) => ({
    id,
    role: 'assistant' as const,
    text: `reply ${id}`,
    ...(at === undefined ? { at: null } : { at: iso(at) }),
    context: [],
  });
  loadHistory(thread, {
    messages: [reply('h1', local(26, 21, 0)), reply('h2'), reply('h3', last)],
    start: 0,
    total: 3,
  });
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp({
    render: () =>
      h(ThreadPane, {
        desk: createDesk(platform),
        chat: createChat(createSeen(localSeenStore(undefined))),
        target: { session: 's1', agent: null },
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
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  await nextTick();
  const rows = () => Array.from(host.querySelectorAll<HTMLElement>('.row'));
  const texts = (id: string) =>
    Array.from(host.querySelectorAll(`[data-testid="${id}"]`), (each) => each.textContent);
  return { rows, texts };
}

test('a row shows its time under the pointer, and all of them on demand', async () => {
  const view = await pane(local(26, 23, 0));
  expect(view.texts('item-time')).toEqual([]);

  view.rows()[0]!.dispatchEvent(new MouseEvent('mouseenter'));
  await nextTick();
  expect(view.texts('item-time')).toEqual(['21:00 · 2 h 30 ago']);
  view.rows()[0]!.dispatchEvent(new MouseEvent('mouseleave'));
  view.rows()[1]!.dispatchEvent(new MouseEvent('mouseenter'));
  await nextTick();
  expect(view.texts('item-time')).toEqual([]);

  times.toggle();
  await nextTick();
  expect(view.texts('item-time')).toEqual(['21:00 · 2 h 30 ago', '23:00 · 30 min ago']);
  expect(view.rows()[0]!.querySelector('.said-at')!.textContent).toBe('26 Dec 2026, 21:00');
  expect(view.rows()[1]!.querySelector('.said-at')).toBeNull();
});

test('the age under the last row comes after a minute and follows a thread at rest', async () => {
  const view = await pane(Date.now());
  expect(view.texts('item-age')).toEqual([]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(view.texts('item-age')).toEqual(['1 min ago']);
  await vi.advanceTimersByTimeAsync(4 * 60_000);
  expect(view.texts('item-age')).toEqual(['5 min ago']);
});

test('a last row without a time shows no age', async () => {
  const view = await pane(undefined);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(view.texts('item-age')).toEqual([]);
});
