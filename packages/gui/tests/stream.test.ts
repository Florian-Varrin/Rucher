import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import type { Client } from '@rucher/protocol';
import { createSeen, localSeenStore } from '../src/chat/seen.ts';
import { createChat, HELD_MS } from '../src/chat/store.ts';
import { applyEvent, keepRows, newThread, workItems } from '../src/chat/thread.ts';
import { keepBlocks, markdownBlocks } from '../src/report/markdown.ts';

let frames: (() => void)[] = [];
let visibility = 'visible';
let hide = () => {};
let listened: Record<string, () => void> = {};

beforeEach(() => {
  vi.useFakeTimers();
  frames = [];
  visibility = 'visible';
  listened = {};
  vi.stubGlobal('window', {
    addEventListener: (type: string, run: () => void) => (listened[type] = run),
  });
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('document', {
    get visibilityState() {
      return visibility;
    },
    addEventListener: (_type: string, run: () => void) => (hide = run),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function chatted() {
  const listeners = new Map<string, (payload: unknown) => void>();
  const client = {
    on(event: string, listener: (payload: unknown) => void) {
      listeners.set(event, listener);
      return () => {};
    },
    request: () => new Promise(() => {}),
  } as unknown as Client;
  const chat = createChat(createSeen(localSeenStore(undefined)));
  chat.attach(client);
  const main = { session: 's1', agent: null };
  const thread = chat.thread(main);
  const emit = (event: string, payload: object) =>
    listeners.get(event)!({ session: 's1', ...payload });
  const piece = (text: string, messageId = 'a') => emit('chat.delta', { messageId, text });
  const frame = () => frames.splice(0).forEach((run) => run());
  const said = () =>
    thread.items.map((item) =>
      item.kind === 'message' ? item.text : item.kind === 'tools' ? 'call' : item.kind,
    );
  return { emit, piece, frame, said, thread };
}

test('the pieces of a frame are applied together', () => {
  const { piece, frame, said } = chatted();
  piece('one ');
  piece('two ');
  piece('other', 'b');
  expect(said()).toEqual([]);
  expect(frames).toHaveLength(1);
  frame();
  expect(said()).toEqual(['one two ', 'other']);
  piece('!', 'b');
  frame();
  expect(said()).toEqual(['one two ', 'other!']);
});

test('a message, a call and a turn end come after the pieces before them', () => {
  const { emit, piece, frame, said, thread } = chatted();
  piece('first');
  emit('chat.tool', {
    id: 't1',
    name: 'Read',
    line: 'reads a file',
    category: 'read',
    raw: {},
    status: 'started',
  });
  piece('second', 'b');
  emit('chat.message', { messageId: 'u', role: 'user', text: 'go on' });
  piece('third', 'c');
  emit('turn.changed', { turn: null });
  expect(said()).toEqual(['first', 'call', 'second', 'go on', 'third']);
  expect(thread.items.every((item) => item.kind !== 'message' || !item.streaming)).toBe(true);
  frame();
  expect(said()).toEqual(['first', 'call', 'second', 'go on', 'third']);
});

test('without a frame the pieces are still applied', () => {
  const late = chatted();
  late.piece('late');
  vi.advanceTimersByTime(HELD_MS);
  expect(late.said()).toEqual(['late']);

  const going = chatted();
  going.piece('held');
  visibility = 'hidden';
  hide();
  expect(going.said()).toEqual(['held']);
  going.piece(' and more');
  expect(going.said()).toEqual(['held and more']);
});

test('leaving the window and coming back to it apply what is held', () => {
  const { piece, said } = chatted();
  piece('left');
  listened.blur!();
  expect(said()).toEqual(['left']);
  piece(' and found');
  listened.focus!();
  expect(said()).toEqual(['left and found']);
});

test('a work row that did not change keeps its object, and so does the list', () => {
  const thread = newThread('full');
  const call = (id: string) =>
    applyEvent(thread, {
      type: 'tool',
      session: 's1',
      id,
      name: 'Read',
      line: 'reads a file',
      category: 'read',
      raw: {},
      status: 'started',
    });
  const piece = (text: string) =>
    applyEvent(thread, { type: 'delta', session: 's1', messageId: 'a', text });
  call('t1');
  piece('Found ');
  const before = keepRows(workItems(thread.items), undefined);
  piece('it.');
  expect(keepRows(workItems(thread.items), before)).toBe(before);

  call('t2');
  const after = keepRows(workItems(thread.items), before);
  expect(after).toHaveLength(3);
  expect(after[0]).toBe(before[0]);
  call('t3');
  const grown = keepRows(workItems(thread.items), after);
  expect(grown[0]).toBe(before[0]);
  expect(grown[2]).not.toBe(after[2]);
  expect(grown[2]).toMatchObject({ tools: [{ id: 't2' }, { id: 't3' }] });
});

test('a text that grows keeps the blocks that did not change', () => {
  const source = '## Title\n\nA paragraph.\n\n- one\n- two\n\nThe la';
  const before = markdownBlocks(source);
  const after = keepBlocks(markdownBlocks(`${source}st one.`), before);
  expect(after).toEqual(markdownBlocks(`${source}st one.`));
  expect(after.slice(0, 3).map((block, index) => block === before[index])).toEqual([
    true,
    true,
    true,
  ]);
  expect(after[3]).not.toBe(before[3]);
});
