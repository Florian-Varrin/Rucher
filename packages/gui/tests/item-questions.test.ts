// @vitest-environment happy-dom
import { EditorView } from '@codemirror/view';
import type { PendingItem, PendingOption } from '@rucher/protocol';
import { createApp, nextTick } from 'vue';
import { expect, test, vi } from 'vite-plus/test';
import { createChat } from '../src/chat/store.ts';
import ItemDock from '../src/item/ItemDock.vue';
import { createSeries } from '../src/item/store.ts';

const option = (id: string, extra: Partial<PendingOption> = {}): PendingOption => ({
  id,
  label: id,
  recommended: false,
  role: 'act',
  turn: false,
  ask: [],
  ...extra,
});

const block: PendingItem = {
  id: 'permission:ask',
  type: 'session-question',
  author: 'session',
  agent: null,
  job: null,
  title: 'The session asks',
  text: 'Which store?\nWhich caches?',
  note: null,
  options: [option('skip', { role: 'close', label: 'Skip' })],
  freeText: null,
  detail: null,
  at: '2026-12-02T00:00:00.000Z',
  question: {
    questions: [
      {
        text: 'Which store?',
        header: 'Store',
        multiSelect: false,
        options: [{ label: 'Redis' }, { label: 'Memory' }],
      },
      {
        text: 'Which caches?',
        header: 'Caches',
        multiSelect: true,
        options: [{ label: 'A' }, { label: 'B' }],
      },
    ],
  },
};

function memoryStorage(start: Record<string, string> = {}) {
  const data = { ...start };
  return {
    getItem: (key: string) => data[key] ?? null,
    setItem: (key: string, value: string) => {
      data[key] = value;
    },
    data,
  };
}

function mount(storage = memoryStorage(), listed: PendingItem[] = [block]) {
  const sent: object[] = [];
  const series = createSeries({
    desk: {
      request: (async (_: string, params: object) => {
        sent.push(params);
        listed.splice(0, listed.length);
        return { line: null, next: null };
      }) as never,
      refresh: () => Promise.resolve(),
    },
    chat: { keepUnsent: async () => {} },
    items: () => listed,
    storage,
  });
  series.open('s1');
  const element = document.createElement('div');
  document.body.append(element);
  const app = createApp(ItemDock, {
    desk: { state: { runners: [], snapshot: null } },
    chat: createChat(),
    series,
    session: 's1',
    item: listed[0] ?? block,
  });
  app.mount(element);
  const find = (id: string) => element.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const close = () => {
    app.unmount();
    element.remove();
  };
  return { sent, series, find, close, element, storage, listed };
}

test('several questions show one at a time, then send every answer together', async () => {
  const { sent, find, close, series } = mount();
  expect(find('ask-form')).toBeNull();
  expect(find('item-options')).not.toBeNull();
  expect(find('question-position')!.textContent).toBe('1 of 2');
  expect(find('item-position')!.textContent).toBe('1 of 1');
  expect(find('item-text')!.textContent).toBe('Which store?');

  find('option-q:0:0')!.click();
  await nextTick();
  series.state.armedAt = 0;
  expect(series.questionAt(block.id)).toBe(1);
  expect(find('question-position')!.textContent).toBe('2 of 2');
  expect(find('item-text')!.textContent).toBe('Which caches?');
  expect(find('question-multi')!.textContent).toBe('More than one can be picked');
  expect(sent).toEqual([]);

  find('option-q:1:0')!.click();
  await nextTick();
  find('option-q:1:1')!.click();
  await nextTick();
  find('option-continue')!.click();
  await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 2000 });
  expect(sent).toMatchObject([{ item: block.id, answers: { 0: 'Redis', 1: ['A', 'B'] } }]);
  close();
});

test('Backspace returns to the previous question with its answer kept', async () => {
  const { find, close, series } = mount();
  find('option-q:0:1')!.click();
  await nextTick();
  series.state.armedAt = 0;
  find('item-dock')!.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }),
  );
  await nextTick();
  expect(series.questionAt(block.id)).toBe(0);
  expect(series.picksOf(block.id)).toEqual({ 0: ['Memory'] });
  close();
});

test('back then Enter keeps the answer already given', async () => {
  const { find, close, series } = mount();
  find('option-q:0:1')!.click();
  await nextTick();
  series.state.armedAt = 0;
  find('item-dock')!.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }),
  );
  await nextTick();
  series.state.armedAt = 0;
  find('item-dock')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await nextTick();
  expect(series.picksOf(block.id)).toEqual({ 0: ['Memory'] });
  expect(series.questionAt(block.id)).toBe(1);
  close();
});

test('a multi-select free text highlights Send, Enter sends it', async () => {
  const storage = memoryStorage();
  const first = mount(storage);
  first.series.pickAnswer(block.id, 0, ['Redis']);
  first.series.writeFree(block.id, 1, 'only prod');
  first.series.pickAnswer(block.id, 1, []);
  first.series.showQuestion(block.id, 1);
  first.close();

  const again = mount(storage);
  await nextTick();
  expect(again.series.questionAt(block.id)).toBe(1);
  expect(again.find('option-continue')!.getAttribute('aria-current')).toBe('true');
  again.series.state.armedAt = 0;
  again
    .find('item-dock')!
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await vi.waitFor(() => expect(again.sent).toHaveLength(1), { timeout: 2000 });
  expect(again.sent).toMatchObject([{ item: block.id, answers: { 0: 'Redis', 1: 'only prod' } }]);
  again.close();
});

test('a multi-select pick replaces an earlier free text', async () => {
  const { sent, find, close, series } = mount();
  find('option-q:0:0')!.click();
  await nextTick();
  series.state.armedAt = 0;
  series.writeFree(block.id, 1, 'only prod');
  await nextTick();
  find('option-q:1:0')!.click();
  await nextTick();
  expect(series.freeOf(block.id)[1] ?? '').toBe('');
  expect(series.picksOf(block.id)[1]).toEqual(['A']);
  find('option-continue')!.click();
  await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 2000 });
  expect(sent).toMatchObject([{ item: block.id, answers: { 0: 'Redis', 1: ['A'] } }]);
  close();
});

test('a text typed after picks replaces them', async () => {
  const { sent, find, close, series } = mount();
  find('option-q:0:0')!.click();
  await nextTick();
  series.state.armedAt = 0;
  find('option-q:1:0')!.click();
  await nextTick();
  expect(series.picksOf(block.id)[1]).toEqual(['A']);
  const dock = find('item-dock')!;
  dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true }));
  await nextTick();
  const field = EditorView.findFromDOM(find('item-text-field')!)!;
  field.dispatch({ changes: { from: 0, insert: 'only prod' } });
  await nextTick();
  expect(series.picksOf(block.id)[1]).toEqual([]);
  find('option-continue')!.click();
  await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 2000 });
  expect(sent).toMatchObject([{ item: block.id, answers: { 0: 'Redis', 1: 'only prod' } }]);
  close();
});

test('answers of one block survive a new series, a new block starts empty', async () => {
  const storage = memoryStorage();
  const first = mount(storage);
  first.find('option-q:0:0')!.click();
  await nextTick();
  first.series.leave();
  first.close();

  const again = mount(storage);
  expect(again.series.picksOf(block.id)).toEqual({ 0: ['Redis'] });
  expect(again.series.questionAt(block.id)).toBe(1);
  again.close();

  const other = { ...block, id: 'permission:next' };
  const fresh = mount(storage, [other]);
  expect(fresh.series.picksOf(other.id)).toEqual({});
  expect(fresh.series.questionAt(other.id)).toBe(0);
  fresh.close();
});

test('answers on disk stay when the waiting list is not loaded', async () => {
  const kept = { picks: { 0: ['Redis'] }, free: {}, at: 1, stamp: 'x' };
  const storage = memoryStorage({
    'rucher.gui.answers': JSON.stringify({ 's1/permission:ask': kept }),
  });
  const series = createSeries({
    desk: { request: vi.fn() as never, refresh: () => Promise.resolve() },
    chat: { keepUnsent: async () => {} },
    items: () => undefined,
    storage,
  });
  await series.holdsAnswer();
  expect(JSON.parse(storage.data['rucher.gui.answers']!)).toEqual({
    's1/permission:ask': kept,
  });
});

test('a second window does not erase answers the first one wrote', () => {
  const storage = memoryStorage();
  const other = { ...block, id: 'permission:other' };
  const listed: Record<string, PendingItem[]> = { s1: [block], s2: [other] };
  const make = () =>
    createSeries({
      desk: { request: vi.fn() as never, refresh: () => Promise.resolve() },
      chat: { keepUnsent: async () => {} },
      items: (id) => listed[id],
      storage,
    });
  const first = make();
  const second = make();
  first.open('s1');
  second.open('s2');
  first.pickAnswer(block.id, 0, ['Redis']);
  second.pickAnswer(other.id, 0, ['Memory']);
  const disk = JSON.parse(storage.data['rucher.gui.answers']!) as Record<string, unknown>;
  expect(Object.keys(disk).sort()).toEqual(['s1/permission:ask', 's2/permission:other']);
});
