import { ERROR_CODES, type PendingItem, ProtocolError } from '@rucher/protocol';
import { expect, test, vi } from 'vite-plus/test';
import { createEarly, type EarlyState, earlyWords, hasLeft } from '../src/desk/early.ts';
import { createSeries, LOST_ERROR, OFFLINE_ERROR } from '../src/item/store.ts';
import { rowState, treeOf } from '../src/tree/tree.ts';

const LEAVES = { type: 'leaves' } as const;

function world() {
  const state: EarlyState = {};
  let reads = 0;
  const early = createEarly({ state, online: () => true, read: () => void reads++ });
  const read = (): void => {
    early.reading('state')();
    early.reading('sessions')();
  };
  return { early, state, read, reads: () => reads };
}

function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const flush = async (): Promise<void> => {
  for (let index = 0; index < 10; index++) await Promise.resolve();
};

test('an effect stays until both reads started after the answer are in', async () => {
  const { early, state, reads } = world();
  const request = held<string>();
  const older = early.reading('state');
  const sending = early.send('s/a', LEAVES, () => request.promise);
  expect(hasLeft(state, 's/a')).toBe(true);
  request.resolve('ok');
  const outcome = await sending;
  expect([reads(), outcome.lost]).toEqual([1, false]);
  older();
  early.reading('sessions')();
  await flush();
  expect(hasLeft(state, 's/a')).toBe(true);
  early.reading('state')();
  await flush();
  // The read that follows says what is true, the item still waiting included.
  expect(state).toEqual({});
});

test('a read that did not count is asked again, once the app is connected', async () => {
  vi.useFakeTimers();
  let connected = true;
  let reads = 0;
  const early = createEarly({ state: {}, online: () => connected, read: () => void reads++ });
  await early.send('s/a', LEAVES, async () => 'ok');
  early.reading('state')(false);
  connected = false;
  vi.advanceTimersByTime(10_000);
  expect(reads).toBe(1);
  connected = true;
  vi.advanceTimersByTime(10_000);
  expect(reads).toBe(2);
  vi.useRealTimers();
});

test('a refusal takes the effect off and keeps the reason', async () => {
  const { early, state } = world();
  const sending = early.send('s/a', LEAVES, () => Promise.reject(new Error('it changed')));
  await expect(sending).rejects.toThrow('it changed');
  expect([hasLeft(state, 's/a'), earlyWords(state['s/a'])]).toEqual([false, 'it changed']);
});

test('a lost connection says it is checking, sends once, and the next read decides', async () => {
  const { early, state, read } = world();
  let sent = 0;
  const sending = early.send('s/a', LEAVES, () => {
    sent++;
    return Promise.reject(new ProtocolError(ERROR_CODES.SERVER_UNAVAILABLE, 'Connection closed'));
  });
  await flush();
  expect([hasLeft(state, 's/a'), earlyWords(state['s/a'])]).toEqual([false, 'Checking…']);
  read();
  expect(await sending).toEqual({ lost: true });
  expect([sent, state]).toEqual([1, {}]);
});

test('two gestures on one subject go in order, and the last one is shown', async () => {
  const { early, state, read } = world();
  const sent: string[] = [];
  const first = held<void>();
  const value = (name: string) => ({ type: 'value', value: name }) as const;
  const one = early.send('s/pin', value('one'), () => (sent.push('one'), first.promise));
  const two = early.send('s/pin', value('two'), async () => void sent.push('two'));
  expect([sent, state['s/pin']?.effect]).toEqual([['one'], value('two')]);
  first.resolve();
  await Promise.all([one, two]);
  expect(sent).toEqual(['one', 'two']);
  read();
  await flush();
  expect(state).toEqual({});
});

const item = (id: string): PendingItem => ({
  id,
  type: 'question',
  author: 'agent',
  agent: 'cart',
  job: null,
  title: `${id} asks`,
  text: id,
  note: null,
  options: [
    {
      id: 'yes',
      label: 'yes',
      recommended: true,
      role: 'act',
      turn: false,
      ask: [],
      effect: LEAVES,
    },
  ],
  freeText: 'Answer cart',
  freeTextEffect: LEAVES,
  detail: null,
  at: '2026-12-02T00:00:00.000Z',
});

function answering(online = true, storage?: Storage) {
  const state: EarlyState = {};
  const listed = [item('a'), item('b')];
  const request = held<{ next: string | null }>();
  const notices: string[] = [];
  const early = createEarly({ state, online: () => online, read: () => {} });
  const series = createSeries({
    desk: {
      early,
      request: (() => request.promise) as never,
      refresh: () => Promise.resolve(),
    },
    chat: { keepUnsent: async () => {} },
    notice: { show: (line) => void notices.push(line) },
    items: () => listed.filter((one) => !hasLeft(state, `s/${one.id}`)),
    ...(storage ? { storage } : {}),
  });
  const read = (): void => {
    early.reading('state')();
    early.reading('sessions')();
  };
  series.open('s');
  return { series, state, listed, request, notices, read, early };
}

const lost = new ProtocolError(ERROR_CODES.SERVER_UNAVAILABLE, 'Connection closed');

test('offline, an answer is refused at once and nothing moves', async () => {
  const { series, state, notices } = answering(false);
  series.write('a', 'ioredis');
  await series.reply({ text: 'ioredis' });
  expect([series.state.item?.id, series.state.error, state, notices]).toEqual([
    'a',
    OFFLINE_ERROR,
    {},
    [],
  ]);
});

test.each([
  ['still waits', false, [`Not answered, a asks: ${LOST_ERROR}`], 'ioredis'],
  ['is gone', true, [], ''],
])('after a lost connection, an item that %s is told by the state', async (_, gone, told, text) => {
  const { series, listed, request, notices, read } = answering();
  series.write('a', 'ioredis');
  const replied = series.reply({ text: 'ioredis' });
  request.reject(lost);
  await flush();
  if (gone) listed.shift();
  read();
  await replied;
  expect([series.state.item?.id, notices, series.textOf('a')]).toEqual(['b', told, text]);
});

test('a text on its way is saved until the server has it', async () => {
  const saved = new Map<string, string>();
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  } as Storage;
  const { series, request } = answering(true, storage);
  series.write('a', 'ioredis');
  const replied = series.reply({ text: 'ioredis' });
  expect(answering(true, storage).series.textOf('a')).toBe('ioredis');
  request.resolve({ next: 'b' });
  await replied;
  expect([...saved.values()]).toEqual(['{}']);
});

test('the list and the counts leave out an item on its way', () => {
  const view = {
    id: 's',
    name: 'shop',
    title: 'shop',
    mode: 'server',
    can: {},
    activity: 'idle',
    age: 'recent',
    archivedAt: null,
    waitingCount: 1,
    pending: [item('a'), item('b')],
    entries: [{ id: 'question:cart', items: ['a', 'b'], count: 2, blocking: 0 }],
  };
  const early: EarlyState = { 's/a': { effect: LEAVES } };
  const shown = () =>
    treeOf({
      snapshot: { workspaces: [{ workspace: 'shop', sessions: [view] }] },
      sessions: [],
      early,
    } as never)[0]!.sessions[0]!;
  expect([
    shown().pending.map((one) => one.id),
    shown().entries[0]!.count,
    shown().waiting,
  ]).toEqual([['b'], 1, 1]);
  early['s/b'] = { effect: LEAVES };
  expect([shown().pending, shown().entries, shown().waiting]).toEqual([[], [], 0]);
});

test.each([
  ['another reply starts', false],
  ['the item changed', true],
])('a refusal is forgotten once %s', async (_, changed) => {
  const { series, state, listed, request } = answering();
  const replied = series.reply({ text: 'ioredis' });
  request.reject(new Error('it changed'));
  await replied;
  expect(state['s/a']?.refused).toBe('it changed');
  if (changed) {
    listed[0] = { ...listed[0]!, text: 'another question' };
    series.sync();
  } else {
    series.open('s', 'a');
    // No effect, so the reply takes the ordinary path.
    delete listed[0]!.options[0]!.effect;
    void series.reply({ option: 'yes' });
  }
  expect([state['s/a'], series.state.error]).toEqual([undefined, null]);
});

test('after a lost connection, a list not known keeps the typed text', async () => {
  const state: EarlyState = {};
  let known = true;
  const early = createEarly({ state, online: () => true, read: () => {} });
  const series = createSeries({
    desk: {
      early,
      request: (() => Promise.reject(lost)) as never,
      refresh: () => Promise.resolve(),
    },
    chat: { keepUnsent: async () => {} },
    items: () => (known ? [item('a')].filter((one) => !hasLeft(state, `s/${one.id}`)) : undefined),
  });
  series.open('s');
  series.write('a', 'ioredis');
  const replied = series.reply({ text: 'ioredis' });
  await flush();
  known = false;
  early.reading('state')();
  early.reading('sessions')();
  await replied;
  expect(series.textOf('a')).toBe('ioredis');
});

test('a row whose last item is on its way says neither waiting nor another activity', () => {
  const view = {
    id: 's',
    name: 'shop',
    title: 'shop',
    mode: 'server',
    can: {},
    activity: 'waiting',
    age: 'recent',
    archivedAt: null,
    waitingCount: 1,
    pending: [item('a')],
    entries: [{ id: 'question:cart', items: ['a'], count: 1, blocking: 0 }],
  };
  const session = treeOf({
    snapshot: { workspaces: [{ workspace: 'shop', sessions: [view] }] },
    sessions: [],
    early: { 's/a': { effect: LEAVES } },
  } as never)[0]!.sessions[0]!;
  expect(rowState(session)).toEqual({ text: '…', tone: 'idle' });
});
