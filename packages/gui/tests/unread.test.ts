import { reactive } from 'vue';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import type { Client, EventName, MethodResult } from '@rucher/protocol';
import { createSeen, localSeenStore, MAX_THREADS } from '../src/chat/seen.ts';
import { createChat } from '../src/chat/store.ts';
import {
  addUserMessage,
  applyActions,
  appendHistoryEvents,
  applyEvent,
  loadHistory,
  newThread,
  prependHistory,
  resetThread,
  type Thread,
  workItems,
} from '../src/chat/thread.ts';
import {
  createUnread,
  FADE_AFTER_MS,
  FADE_MS,
  lastRowSeen,
  markerOf,
  type Sight,
} from '../src/chat/unread.ts';
import { sessionNews, unreadHint } from '../src/tree/tree.ts';

type Page = MethodResult<'chat.history'>;
type Entry = Page['messages'][number];

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();
const reply = (minute: number): Entry => ({
  id: `h${minute}`,
  role: 'assistant',
  text: `reply ${minute}`,
  at: at(minute),
  context: [],
});
const typed = (minute: number): Entry => ({ ...reply(minute), role: 'user' });
const call = (minute: number): Entry => ({
  ...reply(minute),
  text: '',
  tools: [
    { id: `t${minute}`, name: 'Read', line: 'reads', category: 'read', raw: {}, status: 'done' },
  ],
});

function memoryStorage(initial: string | null = null) {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next;
    },
  };
}

function reader(entries: Entry[], page: Partial<Page> = {}) {
  const seen = createSeen(localSeenStore(memoryStorage()));
  const thread: Thread = reactive(newThread('full'));
  const read = (list: Entry[], more: Partial<Page> = {}) =>
    loadHistory(thread, { messages: list, start: 0, total: list.length, ...more });
  read(entries, page);
  let clock = 30;
  const unread = createUnread({
    seen,
    key: () => 's1',
    thread: () => thread,
    items: () => workItems(thread.items),
    now: () => Date.parse(at(clock)),
  });
  const look = (sight: Partial<Sight> = {}) =>
    unread.look({
      present: true,
      covered: false,
      atBottom: true,
      lastRow: -1,
      marker: null,
      ...sight,
    });
  const live = (id: string, minute: number) => {
    clock = minute;
    applyEvent(
      thread,
      { type: 'message', session: 's1', messageId: id, role: 'assistant', text: id },
      at(minute),
    );
  };
  return {
    seen,
    thread,
    unread,
    look,
    live,
    read,
    opened: () => unread.opened(),
    setClock: (minute: number) => (clock = minute),
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test('the separator goes above the first unseen reply, never above own messages or work alone', () => {
  const visit = { from: at(2), until: at(30) };
  const place = (entries: Entry[], loaded = { start: 0, oldestAt: at(1) }) => {
    const thread = newThread('full');
    loadHistory(thread, { messages: entries, start: 0, total: entries.length });
    return markerOf(workItems(thread.items), visit, loaded);
  };
  expect(place([reply(1), typed(3), call(4), reply(5), reply(6)])).toEqual({ id: 'h5' });
  expect(place([reply(1), typed(3), call(4)])).toBeNull();
  expect(place([reply(1), reply(2)])).toBeNull();
  expect(place([reply(1), { ...reply(3), kind: 'event', role: 'user' }])).toEqual({ id: 'h3' });
  // A job line is new by its first event: an update leaves it where it was read.
  const jobs = [{ id: 'h3', job: 1, title: null, text: 'plan is planning', at: at(3), events: [] }];
  const thread = newThread('full');
  loadHistory(thread, { messages: [reply(1), { ...reply(3), kind: 'job' }], jobs });
  expect(markerOf(workItems(thread.items), visit, { start: 0, oldestAt: at(1) })).toEqual({
    id: 'h3',
  });
  expect(place([reply(40)], { start: 0, oldestAt: at(40) })).toBeNull();
});

test('an unseen stretch longer than what is loaded has no place until the older chunk is there', () => {
  const { thread, unread, seen } = reader([reply(8), reply(9)], { start: 2, total: 4 });
  seen.mark('s1', { id: null, at: at(5) });
  unread.begin();
  expect(unread.marker.value).toEqual({ id: null });
  prependHistory(thread, { messages: [reply(5), reply(6)], start: 0, total: 4 });
  expect(unread.marker.value).toEqual({ id: 'h6' });
});

test('a thread never opened has no separator, and reading it marks it seen', () => {
  const { unread, look, seen } = reader([reply(1), reply(2)]);
  unread.begin();
  look();
  expect(unread.marker.value).toBeNull();
  expect(seen.last('s1')).toEqual({ id: 'h2', at: at(2) });
});

test('an empty thread is seen as of now', () => {
  const { unread, look, seen } = reader([]);
  unread.begin();
  look();
  expect(seen.last('s1')).toEqual({ id: null, at: at(30) });
});

test('only rows whose bottom edge was reached are seen, and seen never goes back', () => {
  const { unread, look, seen } = reader([reply(1), reply(2), reply(3)]);
  unread.begin();
  look({ atBottom: false, lastRow: 1 });
  expect(seen.last('s1')?.id).toBe('h2');
  look({ atBottom: false, lastRow: 0 });
  expect(seen.last('s1')?.id).toBe('h2');
  look({ atBottom: false, lastRow: -1 });
  expect(seen.last('s1')?.id).toBe('h2');

  const box = (bottom: number) => ({ getBoundingClientRect: () => ({ top: 0, bottom }) });
  expect(lastRowSeen(box(600), [box(100), box(600), box(601)])).toBe(1);
  expect(lastRowSeen(box(600), [box(700)])).toBe(-1);
});

test('nothing is seen while the window is away; coming back starts a visit', () => {
  const { unread, look, live, seen, setClock } = reader([reply(1)]);
  unread.begin();
  look();
  look({ present: false });
  live('away', 31);
  look({ present: false });
  expect(seen.last('s1')?.at).toBe(at(1));
  expect(unread.marker.value).toBeNull();
  setClock(32);
  look();
  expect(unread.marker.value).toEqual({ id: 'away' });
  expect(seen.last('s1')?.at).toBe(at(31));
});

test('a separator not reached yet stays when the window loses the focus and gets it back', () => {
  const { unread, look, seen } = reader([reply(1), reply(2), reply(3)]);
  seen.mark('s1', { id: null, at: at(1) });
  unread.begin();
  look({ marker: 'above' });
  expect(unread.above.value).toBe(true);
  look({ present: false, marker: 'above' });
  look({ marker: 'above' });
  expect(unread.marker.value).toEqual({ id: 'h2' });
});

test('live replies neither create a separator nor move it, a reconnect keeps it', () => {
  const { unread, look, live, seen, thread, read } = reader([reply(1), reply(2)]);
  unread.begin();
  look();
  live('live', 31);
  look();
  expect(unread.marker.value).toBeNull();

  const other = reader([reply(1), reply(2)]);
  other.seen.mark('s1', { id: null, at: at(1) });
  other.unread.begin();
  other.look({ marker: 'above' });
  other.live('live', 31);
  other.look({ marker: 'above' });
  expect(other.unread.marker.value).toEqual({ id: 'h2' });
  resetThread(other.thread);
  expect(other.unread.marker.value).toBeNull();
  other.read([reply(1), reply(2), { ...reply(31), text: 'live' }]);
  expect(other.unread.marker.value).toEqual({ id: 'h2' });

  resetThread(thread);
  read([reply(1), reply(2), { ...reply(31), text: 'live' }]);
  unread.begin();
  expect(unread.marker.value).toBeNull();
  expect(seen.last('s1')?.at).toBe(at(31));
});

test('back after being away, the separator goes above the first reply that arrived meanwhile', () => {
  const { unread, look, live } = reader([reply(1)]);
  unread.begin();
  look();
  look({ present: false });
  for (const minute of [31, 32, 33, 34]) live(`away${minute}`, minute);
  look({ present: false });
  look();
  expect(unread.marker.value).toEqual({ id: 'away31' });
});

test('replies read live stay above the separator placed on coming back', () => {
  const { unread, look, live, seen } = reader([reply(1), reply(2)]);
  seen.mark('s1', { id: null, at: at(1) });
  unread.begin();
  look({ marker: 'inside' });
  live('read', 31);
  look({ marker: 'above' });
  look({ present: false, marker: 'above' });
  live('first', 32);
  live('second', 33);
  look({ present: false, marker: 'above' });
  look({ marker: 'above' });
  expect(unread.marker.value).toEqual({ id: 'first' });
  // The separator sighted was the old one.
  expect(unread.above.value).toBe(false);
});

test('a thread loaded while the window is away keeps its separator above all that is unseen', () => {
  const { unread, look, live, seen } = reader([reply(1), reply(2)]);
  seen.mark('s1', { id: null, at: at(1) });
  unread.begin();
  look({ present: false });
  expect(unread.marker.value).toEqual({ id: 'h2' });
  live('later', 31);
  look({ marker: 'above' });
  expect(unread.marker.value).toEqual({ id: 'h2' });
  expect(unread.above.value).toBe(true);
});

test('a reply that started during the absence and still streams gets the separator', () => {
  for (const older of [false, true]) {
    const { unread, look, thread, seen, setClock } = reader([reply(1), reply(2)]);
    seen.mark('s1', { id: null, at: at(older ? 1 : 2) });
    unread.begin();
    look({ marker: 'above' });
    look({ present: false });
    applyEvent(thread, { type: 'delta', session: 's1', messageId: 'm', text: 'on' });
    look({ present: false });
    setClock(31);
    look({ marker: 'above' });
    expect(unread.marker.value).toEqual({ id: 'm' });
    const done = { type: 'message', session: 's1', messageId: 'm', role: 'assistant' } as const;
    applyEvent(thread, { ...done, text: 'on it' }, at(32));
    look();
    expect(unread.marker.value).toEqual({ id: 'm' });
  }
});

test('a reply already streaming when the reader left is not new on the return', () => {
  const { unread, look, thread } = reader([reply(1)]);
  unread.begin();
  look();
  applyEvent(thread, { type: 'delta', session: 's1', messageId: 'm', text: 'on' });
  look();
  look({ present: false });
  look();
  expect(unread.marker.value).toBeNull();
});

function shown() {
  const setup = reader([reply(1), reply(2), reply(3)]);
  setup.seen.mark('s1', { id: null, at: at(1) });
  setup.unread.begin();
  return setup;
}

test('the separator leaves once it was in front of the reader long enough, anywhere in the thread', () => {
  const { unread, look } = shown();
  look({ atBottom: false, lastRow: 1, marker: 'inside' });
  vi.advanceTimersByTime(FADE_AFTER_MS - 1);
  look({ atBottom: false, lastRow: 1, marker: 'inside' });
  expect(unread.fading.value).toBe(false);
  vi.advanceTimersByTime(1);
  expect(unread.fading.value).toBe(true);
  expect(unread.marker.value).toEqual({ id: 'h2' });
  look({ present: false, marker: 'inside' });
  vi.advanceTimersByTime(FADE_MS);
  expect(unread.marker.value).toBeNull();
  expect(unread.above.value).toBe(false);
});

test('losing the focus or the separator starts the delay again from zero', () => {
  const losses = [
    { present: false },
    { covered: true },
    { marker: 'above' },
    { marker: 'below' },
  ] as const;
  for (const lost of losses) {
    const { unread, look } = shown();
    look({ marker: 'inside' });
    vi.advanceTimersByTime(2000);
    look({ marker: 'inside', ...lost });
    vi.advanceTimersByTime(FADE_AFTER_MS * 10);
    expect(unread.marker.value).toEqual({ id: 'h2' });
    expect(unread.fading.value).toBe(false);
    look({ marker: 'inside' });
    vi.advanceTimersByTime(FADE_AFTER_MS - 1);
    expect(unread.fading.value).toBe(false);
    vi.advanceTimersByTime(1 + FADE_MS);
    expect(unread.marker.value).toBeNull();
  }
});

test('a separator never on screen, or in a window never in front, stays', () => {
  for (const sight of [{ marker: 'above' }, { present: false, marker: 'inside' }] as const) {
    const { unread, look } = shown();
    look(sight);
    vi.advanceTimersByTime(FADE_AFTER_MS * 10);
    expect(unread.marker.value).toEqual({ id: 'h2' });
  }
});

test('a history being read again stops the delay', () => {
  const { unread, look, thread, read } = shown();
  look({ marker: 'inside' });
  resetThread(thread);
  look();
  vi.advanceTimersByTime(FADE_AFTER_MS + FADE_MS);
  read([reply(1), reply(2), reply(3)]);
  expect(unread.marker.value).toEqual({ id: 'h2' });
});

test("another thread's visit is not cleared by the fade of the one left", () => {
  const { unread, look, seen } = reader([reply(1), reply(2)]);
  seen.mark('s1', { id: null, at: at(1) });
  unread.begin();
  look({ marker: 'inside' });
  unread.begin();
  vi.advanceTimersByTime(FADE_AFTER_MS + FADE_MS);
  expect(unread.fading.value).toBe(false);
});

test("what a turn's end reads again counts as seen at the bottom", () => {
  const { unread, look, thread, seen } = reader([reply(1)]);
  unread.begin();
  look();
  appendHistoryEvents(thread, { messages: [call(33)], start: 1, total: 2 });
  look();
  expect(seen.last('s1')).toEqual({ id: 'h33', at: at(33) });
});

test("a human's message the server sends back is seen, never new, and leaves the queue apart", () => {
  const { unread, look, thread, seen, setClock } = reader([reply(1)]);
  unread.begin();
  look();
  look({ present: false });
  const sent = { session: 's1', messageId: 'u1', text: 'go on' };
  applyEvent(thread, { type: 'queued', ...sent, at: at(31), state: 'queued' }, at(31));
  expect(workItems(thread.items)).toHaveLength(1);
  applyEvent(thread, { type: 'message', ...sent, role: 'user' }, at(32));
  setClock(33);
  look();
  expect(unread.marker.value).toBeNull();
  expect(seen.last('s1')).toEqual({ id: 'u1', at: at(32) });
});

test('a trace of a message sent elsewhere carries no time, so it never moves what is seen', () => {
  const { unread, look, thread, seen } = reader([reply(1)]);
  addUserMessage(thread, 'sent-1', 'hello');
  unread.begin();
  look();
  expect(seen.last('s1')?.id).toBe('h1');
});

test('seen threads survive a restart, stay bounded, and a broken or refused storage is ignored', () => {
  const storage = memoryStorage();
  const first = createSeen(localSeenStore(storage));
  first.mark('s1', { id: 'a', at: at(1) });
  first.arrived('s1', at(2));
  const second = createSeen(localSeenStore(storage));
  expect(second.last('s1')).toEqual({ id: 'a', at: at(1), arrived: at(2) });
  expect(second.unread('s1')).toBe(true);
  second.open('s1', at(2));
  const third = createSeen(localSeenStore(storage));
  expect(third.unread('s1')).toBe(false);
  expect(third.last('s1')?.id).toBe('a');

  for (let index = 0; index < MAX_THREADS; index++) {
    second.mark(`t${index}`, { id: null, at: at(3) });
  }
  expect(second.last('s1')).toBeUndefined();
  expect(second.last('t0')).toBeDefined();

  for (const broken of ['{', '[]', '{"s1":null}', '{"s1":{"at":"x"}}']) {
    expect(createSeen(localSeenStore(memoryStorage(broken))).last('s1')).toBeUndefined();
  }
  const refused = createSeen(
    localSeenStore({
      getItem: () => {
        throw new Error('refused');
      },
      setItem: () => {
        throw new Error('refused');
      },
    }),
  );
  refused.mark('s1', { id: null, at: at(1) });
  expect(refused.last('s1')?.at).toBe(at(1));
});

test('another window that read further is followed, one behind is not', () => {
  let listener: ((event: StorageEvent) => void) | undefined;
  const window = {
    addEventListener: (_type: string, added: unknown) => {
      listener = added as typeof listener;
    },
  } as unknown as Window;
  const seen = createSeen(localSeenStore(memoryStorage(), window));
  seen.mark('s1', { id: 'b', at: at(5) });
  const send = (value: unknown) =>
    listener!({ key: 'rucher.gui.seen', newValue: JSON.stringify(value) } as StorageEvent);
  send({ s1: { id: 'a', at: at(2), arrived: at(6) } });
  expect(seen.last('s1')).toEqual({ id: 'b', at: at(5), arrived: at(6) });
  send({ s1: { id: 'c', at: at(7) } });
  expect(seen.unread('s1')).toBe(false);
});

test('a live reply, event or agent line makes a thread already opened unread', () => {
  vi.setSystemTime(at(10));
  const listeners = new Map<string, (payload: unknown) => void>();
  const client = {
    on: (event: string, listener: (payload: unknown) => void) => listeners.set(event, listener),
  } as unknown as Client;
  const emit = (event: EventName, payload: object) => listeners.get(event)!(payload);
  const chat = createChat(createSeen(localSeenStore(undefined)));
  chat.attach(client);
  const text = { session: 's1', messageId: 'm1', role: 'assistant', text: 'done' };
  emit('chat.message', { ...text, agent: 'plan' });
  expect(chat.seen.unread('s1/plan')).toBe(false);

  chat.seen.mark('s1', { id: null, at: at(5) });
  chat.seen.mark('s1/plan', { id: null, at: at(5) });
  emit('chat.delta', { session: 's1', messageId: 'm2', text: 'do' });
  emit('chat.message', { ...text, messageId: 'e1', role: 'user', kind: 'event' });
  emit('chat.message', {
    session: 's1',
    messageId: 'l1',
    kind: 'agent',
    about: 'plan',
    text: 'finished',
    at: at(10),
  });
  expect(chat.seen.unread('s1')).toBe(true);
  emit('chat.message', { ...text, agent: 'plan' });
  expect(chat.seen.unread('s1/plan')).toBe(true);
  expect(chat.seen.unread('s1')).toBe(true);
  chat.seen.mark('s1', { id: 'l1', at: at(10) });
  emit('chat.message', { ...text, thread: 7 });
  expect(chat.seen.unread('s1')).toBe(false);
  chat.seen.mark('s1/plan', { id: 'm1', at: at(10) });
  expect(chat.seen.unread('s1/plan')).toBe(false);
});

test('an action line is new, except the gesture of the user', () => {
  const thread = newThread('full');
  const line = (id: string, minute: number, by: 'user' | 'session') => ({
    id,
    at: at(minute),
    text: 'stopped',
    by,
    agents: [{ name: 'api', known: true }],
    calls: [],
  });
  applyActions(thread, [line('act-1', 3, 'user')]);
  const visit = { from: at(1), until: at(9) };
  const loaded = { start: null, oldestAt: null };
  expect(markerOf(workItems(thread.items), visit, loaded)).toBeNull();
  applyActions(thread, [line('act-1', 3, 'user'), line('act-2', 4, 'session')]);
  expect(markerOf(workItems(thread.items), visit, loaded)).toEqual({ id: 'act-2' });
});

test('a line told while the history loads stays', () => {
  const thread = newThread('full');
  thread.history = 'loading';
  applyActions(thread, [
    {
      id: 'act-1',
      at: at(3),
      text: 'Session started',
      by: 'session',
      agents: [{ name: 'api', known: true }],
      calls: [],
    },
  ]);
  loadHistory(thread, { messages: [typed(1)], actions: [] });
  expect(thread.items.map((item) => item.id)).toContain('act-1');
});

test('opening a thread clears its unread mark, even if the window is away', () => {
  const { seen, unread, opened } = reader([reply(1), reply(2)]);
  seen.mark('s1', { id: 'h1', at: at(1) });
  seen.arrived('s1', at(2));
  expect(seen.unread('s1')).toBe(true);
  unread.begin();
  opened();
  expect(seen.unread('s1')).toBe(false);
  expect(seen.last('s1')?.id).toBe('h1');
});

test('the hover names what is new on a session and on an agent', () => {
  expect(unreadHint(true, [])).toBe('New reply');
  expect(unreadHint(false, ['plan'])).toBe('New in plan');
  expect(unreadHint(true, ['plan', 'headers'])).toBe('New reply · New in plan, headers');
  const session = {
    view: {
      agents: [{ name: 'plan' }],
      jobs: [{ finished: [{ name: 'redis', abbr: 'im' }] }],
    },
  } as never;
  expect(
    sessionNews(
      session,
      (name) => (name === 'redis' ? 't' : undefined),
      undefined,
      (name) => name === 'redis',
    ),
  ).toEqual({ own: false, agents: ['redis'] });
  expect(
    unreadHint(
      true,
      sessionNews(
        session,
        () => 't',
        undefined,
        (name) => name === null || name === 'plan',
      ).agents,
    ),
  ).toBe('New reply · New in plan');
  expect(
    sessionNews(
      { view: null },
      () => undefined,
      undefined,
      () => false,
    ),
  ).toEqual({
    own: false,
    agents: [],
  });
});

test('opening a session clears its row, and a later arrival brings it back', () => {
  const storage = memoryStorage();
  const seen = createSeen(localSeenStore(storage));
  const session = {
    view: { agents: [{ name: 'plan' }], jobs: [] },
  } as never;
  const news = (store: typeof seen, opened: string | undefined) =>
    sessionNews(
      session,
      (name) => store.last(name === null ? 's1' : `s1/${name}`)?.arrived,
      opened,
      (name) => store.unread(name === null ? 's1' : `s1/${name}`),
    );

  seen.mark('s1', { id: null, at: at(1) });
  seen.arrived('s1', at(2));
  expect(news(seen, undefined)).toEqual({ own: true, agents: [] });
  seen.openSession('s1', at(3));
  expect(news(seen, seen.sessionOpened('s1'))).toEqual({ own: false, agents: [] });

  seen.mark('s1/plan', { id: null, at: at(1) });
  seen.arrived('s1/plan', at(4));
  expect(news(seen, seen.sessionOpened('s1'))).toEqual({ own: false, agents: ['plan'] });
  seen.openSession('s1', at(5));
  expect(news(seen, seen.sessionOpened('s1'))).toEqual({ own: false, agents: [] });
  expect(seen.unread('s1/plan')).toBe(true);

  const again = createSeen(localSeenStore(storage));
  expect(again.sessionOpened('s1')).toBe(at(5));
  expect(news(again, again.sessionOpened('s1'))).toEqual({ own: false, agents: [] });
  expect(again.unread('s1/plan')).toBe(true);
  again.arrived('s1/plan', at(6));
  expect(news(again, again.sessionOpened('s1'))).toEqual({ own: false, agents: ['plan'] });
  again.open('s1/plan', at(6));
  expect(again.unread('s1/plan')).toBe(false);
  expect(news(again, again.sessionOpened('s1'))).toEqual({ own: false, agents: [] });
});

test('two windows sharing storage clear a later stamp of the same reply when the thread is in view', () => {
  let value: string | null = null;
  const listeners: ((event: StorageEvent) => void)[] = [];
  const storage = {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next;
      for (const listener of listeners) {
        listener({ key: 'rucher.gui.seen', newValue: next } as StorageEvent);
      }
    },
  };
  const window = {
    addEventListener: (_type: string, added: unknown) => {
      listeners.push(added as (event: StorageEvent) => void);
    },
  } as unknown as Window;
  const first = createSeen(localSeenStore(storage, window));
  const second = createSeen(localSeenStore(storage, window));
  first.mark('s1', { id: null, at: at(1) });
  first.arrived('s1', at(2));
  first.open('s1', at(2));
  first.openSession('s1', at(2));
  second.arrived('s1', at(3));
  expect(first.last('s1')?.arrived).toBe(at(3));
  expect(first.unread('s1')).toBe(true);
  first.open('s1', at(4));
  first.openSession('s1', at(4));
  expect(first.unread('s1')).toBe(false);
  expect(first.sessionOpened('s1')).toBe(at(4));
});
