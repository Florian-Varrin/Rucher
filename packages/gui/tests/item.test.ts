import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test } from 'vite-plus/test';
import type { PendingItem, PendingOption } from '@rucher/protocol';
import { createChat } from '../src/chat/store.ts';
import ItemDock from '../src/item/ItemDock.vue';
import { optionRows } from '../src/item/rows.ts';
import { ARM_MS, asksForm, digitRow, recommendedRow, skipped } from '../src/item/series.ts';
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

function item(id: string, extra: Partial<PendingItem> = {}): PendingItem {
  return {
    id,
    type: 'question',
    author: 'agent',
    agent: 'cart',
    job: null,
    title: `${id} asks`,
    text: `runs \`${id}\``,
    note: null,
    options: [option('yes'), option('no', { recommended: true })],
    freeText: 'Answer cart',
    detail: null,
    at: '2026-12-02T00:00:00.000Z',
    ...extra,
  };
}

// A server that drops the replied item and names the one after it.
function world(ids: string[]) {
  const listed = ids.map((id) => item(id));
  const sent: object[] = [];
  const kept: string[] = [];
  let failure: object | null = null;
  let clock = 1000;
  const series = createSeries({
    desk: {
      request: (async (_: string, params: { item: string }) => {
        if (failure) throw Object.assign(new Error('refused'), failure);
        sent.push(params);
        const at = listed.findIndex((one) => one.id === params.item);
        listed.splice(at, 1);
        return { line: null, next: listed[at]?.id ?? null };
      }) as never,
      refresh: () => Promise.resolve(),
    },
    chat: { keepUnsent: async (_, content) => void kept.push(content.text) },
    items: () => listed,
    now: () => clock,
  });
  return {
    series,
    listed,
    sent,
    kept,
    later: () => (clock += ARM_MS),
    wait: (ms: number) => (clock += ms),
    refuse: (value: object | null) => (failure = value),
  };
}

test('a series goes item by item, grows with what arrives, and ends on the composer', async () => {
  const { series, listed, later } = world(['a', 'b']);
  series.open('s1');
  expect([series.state.item?.id ?? null, series.state.ids]).toEqual(['a', ['a', 'b']]);
  listed.push(item('c'));
  series.sync();
  expect(series.state.ids).toEqual(['a', 'b', 'c']);
  await series.reply({ option: 'yes' });
  expect(series.state.item?.id ?? null).toBe('b');
  later();
  await series.reply({ option: 'yes' });
  later();
  await series.reply({ option: 'yes' });
  expect([series.state.item?.id ?? null, series.state.ids]).toEqual([null, []]);
});

test('items are numbered in the order they are shown', async () => {
  const { series, listed } = world(['a', 'b', 'c']);
  series.open('s1', 'b');
  expect(series.state.ids).toEqual(['b', 'a', 'c']);
  await series.reply({ option: 'yes' });
  expect([series.state.item?.id ?? null, series.state.ids.indexOf('c')]).toEqual(['c', 1]);
  expect(listed.map((one) => one.id)).toEqual(['a', 'c']);
});

test('a second press right after a reply answers nothing', async () => {
  const { series, sent, later } = world(['a', 'b']);
  series.open('s1');
  await Promise.all([series.reply({ option: 'yes' }), series.reply({ option: 'yes' })]);
  await series.reply({ option: 'yes' });
  expect([sent.length, series.state.item?.id ?? null]).toEqual([1, 'b']);
  later();
  await series.reply({ option: 'yes' });
  expect(sent).toHaveLength(2);
});

test('skipping goes round without answering, and each item keeps its text', () => {
  const { series } = world(['a', 'b']);
  series.open('s1');
  series.write('a', 'half');
  series.skip();
  expect([series.state.item?.id ?? null, series.textOf('b')]).toEqual(['b', '']);
  series.skip();
  expect([series.state.item?.id ?? null, series.textOf('a')]).toEqual(['a', 'half']);
  series.leave();
  series.open('s1', 'a');
  expect(series.textOf('a')).toBe('half');
});

test('a refused reply keeps the text in place', async () => {
  const { series, kept, refuse } = world(['a', 'b']);
  series.open('s1');
  series.write('a', 'ioredis');
  refuse({});
  await series.reply({ text: 'ioredis' });
  expect(series.state.error).toBe('refused');
  expect([series.state.item?.id ?? null, series.textOf('a'), kept]).toEqual(['a', 'ioredis', []]);
});

test.each([
  ['the list', false],
  ['the reply', true],
])(
  'an item gone, told by %s, stays on screen until a key, and nothing is sent',
  async (_, byReply) => {
    const { series, listed, sent, kept, wait, refuse } = world(['a', 'b']);
    series.open('s1');
    series.write('a', 'iored');
    listed.shift();
    if (byReply) {
      refuse({ data: { code: 'PENDING_GONE' } });
      await series.reply({ text: 'iored' });
      refuse(null);
    } else series.sync();
    // The person types on, past the guard, then presses Enter.
    series.write('a', 'ioredis');
    wait(ARM_MS * 3);
    await series.reply({ text: 'ioredis' });
    await series.reply({ option: 'yes' });
    expect(sent).toEqual([]);
    expect([series.state.item?.id, series.state.frozen]).toEqual(['a', 'gone']);
    series.skip();
    expect([series.state.item?.id, series.state.frozen, series.state.ids]).toEqual([
      'b',
      null,
      ['b'],
    ]);
    expect(kept).toEqual(['ioredis']);
  },
);

test('a changed item takes no key, and Alt+N shows it again before going on', async () => {
  const { series, listed, sent, wait } = world(['a', 'b']);
  series.open('s1');
  series.write('a', 'half');
  listed[0] = item('a', { options: [option('accept', { recommended: true })] });
  wait(ARM_MS * 3);
  await series.reply({ option: 'yes' });
  expect([sent, series.state.frozen]).toEqual([[], 'changed']);
  expect(series.state.item!.options[0]!.id).toBe('yes');
  series.skip();
  expect([series.state.item!.id, series.state.frozen, series.state.option]).toEqual([
    'a',
    null,
    'accept',
  ]);
  expect(series.textOf('a')).toBe('half');
  series.skip();
  expect(series.state.item!.id).toBe('b');
});

test("an agent's proposal in a discussion is what Alt+N shows", () => {
  const { series, listed } = world(['a', 'b']);
  listed[0] = item('a', { thread: { id: 7, proposal: null } });
  series.open('s1');
  listed[0] = item('a', {
    thread: { id: 7, proposal: 'fix it' },
    options: [option('accept', { recommended: true }), option('later', { role: 'later' })],
  });
  series.sync();
  expect(series.state.frozen).toBe('changed');
  series.skip();
  expect([series.state.item!.id, series.state.item!.thread!.proposal]).toEqual(['a', 'fix it']);
});

test('ways to put an item off come and go in place, unless the highlighted one goes', () => {
  const later = (id: string) => option(id, { role: 'later' });
  const offering = (...extra: PendingOption[]) =>
    item('a', { options: [option('yes', { recommended: true }), later('later'), ...extra] });
  const { series, listed } = world(['a']);
  listed[0] = offering(later('after:x'), later('after:y'));
  series.open('s1');
  series.state.option = 'after:y';
  const revision = series.state.revision;
  listed[0] = offering(later('after:y'), later('after:z'));
  series.sync();
  expect([series.state.frozen, series.state.option]).toEqual([null, 'after:y']);
  expect(series.state.revision).toBe(revision);
  expect(series.state.item!.options.map((one) => one.id)).toEqual([
    'yes',
    'later',
    'after:y',
    'after:z',
  ]);
  listed[0] = offering(later('after:z'));
  series.sync();
  expect(series.state.frozen).toBe('changed');
});

test("an option's fields outlive the item being left, and go to the drafts with it", () => {
  const { series, listed, kept } = world(['a', 'b']);
  series.open('s1');
  series.writeField('a', 'launch', 'mission', 'Bench it');
  series.leave();
  series.open('s1');
  expect(series.fieldOf('a', 'launch', 'mission')).toBe('Bench it');
  series.leave();
  listed.shift();
  series.sync();
  expect(kept).toEqual(['Bench it']);
});

test('the rows are the options, a question adds its descriptions', () => {
  const question = {
    questions: [
      {
        text: 'Which?',
        header: 'Store',
        multiSelect: false,
        options: [{ label: 'yes', description: 'deployed' }],
      },
    ],
  };
  const rows = optionRows(item('a', { question }));
  expect(rows.map((row) => row.id)).toEqual(['yes', 'no']);
  expect(rows[0]!.description).toBe('deployed');
  expect(asksForm({ question })).toBe(false);
  expect(recommendedRow(rows)).toBe(1);
  expect(skipped(['a'], 'a', new Set(['a']))).toBeNull();
  expect(digitRow({ code: 'Digit2', key: 'é' })).toBe(1);
  expect(digitRow({ code: 'KeyA', key: 'a' })).toBeNull();
});

test('the dock shows what the server says of the item, and what is being kept', async () => {
  const { series } = world(['a', 'b']);
  series.open('s1');
  const html = await renderToString(
    createSSRApp(ItemDock, {
      desk: { state: { snapshot: null } },
      chat: createChat(),
      series,
      session: 's1',
      item: item('a', { detail: { type: 'raw', text: '{"command":"x"}' }, note: 'why' }),
      kept: 'my draft',
    }),
  );
  expect(html).toContain('a asks');
  expect(html).toContain('1 of 2');
  expect(html).toMatch(/<code[^>]*>a<\/code>/);
  expect(html).toContain('data-testid="item-raw"');
  expect(html).toContain('aria-describedby="item-text item-note"');
  expect(html).toContain('data-testid="option-no"');
  expect(html).toContain('my draft');
});

test('several picks draw the whole form, with what else the item offers', async () => {
  const { series } = world(['a']);
  series.open('s1');
  const html = await renderToString(
    createSSRApp(ItemDock, {
      desk: { state: { snapshot: null } },
      chat: createChat(),
      series,
      session: 's1',
      item: item('a', {
        options: [option('label:0'), option('skip', { role: 'close' })],
        question: {
          questions: [
            { text: 'Which?', header: 'Store', multiSelect: true, options: [{ label: 'Redis' }] },
          ],
        },
      }),
      kept: '',
    }),
  );
  expect(html).toContain('data-testid="ask-option-1-1"');
  expect(html).toContain('data-testid="ask-skip"');
  expect(html).not.toContain('data-testid="ask-label:0"');
  expect(html).not.toContain('data-testid="item-options"');
});

test('a discussed item shows its thread and what the agent proposes', async () => {
  const chat = createChat();
  chat.thread({ session: 's1', agent: 'cart', thread: 7 }).items.push({
    kind: 'message',
    id: 'm1',
    role: 'assistant',
    text: 'It leaks a socket.',
    at: '2026-12-02T00:00:00.000Z',
    streaming: false,
  } as never);
  const { series } = world(['a']);
  series.open('s1');
  const html = await renderToString(
    createSSRApp(ItemDock, {
      desk: { state: { snapshot: null, activities: {} } },
      chat,
      series,
      session: 's1',
      item: item('a', { thread: { id: 7, proposal: 'fix it' } }),
      kept: '',
    }),
  );
  expect(html).toContain('It leaks a socket.');
  expect(html).toContain('fix it');
});
