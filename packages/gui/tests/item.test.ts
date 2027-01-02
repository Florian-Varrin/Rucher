import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test } from 'vite-plus/test';
import type { PendingItem, PendingOption } from '@rucher/protocol';
import { createChat } from '../src/chat/store.ts';
import ItemDock from '../src/item/ItemDock.vue';
import { cutBelow, optionRows } from '../src/item/rows.ts';
import {
  ARM_MS,
  walksQuestions,
  digitRow,
  isHeldPick,
  recommendedRow,
  skipped,
} from '../src/item/series.ts';
import { heldCall } from '../src/item/raw.ts';
import { plainLine } from '../src/chat/tools.ts';
import { createEarly, hasLeft } from '../src/desk/early.ts';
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
  let held: Promise<void> | null = null;
  const notices: string[] = [];
  const early = createEarly({
    state: {},
    online: () => true,
    read: () =>
      queueMicrotask(() => {
        early.reading('state')();
        early.reading('sessions')();
      }),
  });
  const series = createSeries({
    notice: { show: (line) => void notices.push(line) },
    desk: {
      early,
      request: (async (_: string, params: { item: string }) => {
        await held;
        if (failure) throw Object.assign(new Error('refused'), failure);
        sent.push(params);
        const at = listed.findIndex((one) => one.id === params.item);
        listed.splice(at, 1);
        return { line: null, next: listed[at]?.id ?? null };
      }) as never,
      refresh: () => Promise.resolve(),
    },
    chat: { keepUnsent: async (_, content) => void kept.push(content.text) },
    items: () => listed.filter((one) => !hasLeft(early.state, `s1/${one.id}`)),
    // As the server lists them: the questions of an agent are one.
    entries: () =>
      [...new Set(listed.map((one) => one.agent))].map((agent) => {
        const own = listed.filter((one) => one.agent === agent).map((one) => one.id);
        return { id: `question:${agent}`, items: own, count: own.length, blocking: 0 };
      }),
    now: () => clock,
  });
  return {
    series,
    listed,
    sent,
    kept,
    notices,
    early,
    // Keeps requests unanswered until the returned function is called.
    hold: () => {
      let release = () => {};
      held = new Promise((resolve) => (release = resolve));
      return release;
    },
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

test('several questions keep their picks and texts until the item is answered', async () => {
  const { series, later } = world(['a', 'b']);
  series.open('s1');
  series.pickAnswer('a', 0, ['yes']);
  series.writeFree('a', 1, 'ioredis');
  series.leave();
  series.open('s1', 'a');
  expect([series.picksOf('a'), series.freeOf('a')]).toEqual([{ 0: ['yes'] }, { 1: 'ioredis' }]);
  later();
  await series.reply({ answers: { 0: 'yes', 1: 'ioredis' } });
  expect([series.picksOf('a'), series.freeOf('a')]).toEqual([{}, {}]);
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
  expect(walksQuestions({ question })).toBe(false);
  expect(recommendedRow(rows)).toBe(1);
  expect(skipped(['a'], 'a', new Set(['a']))).toBeNull();
  expect(digitRow({ code: 'Digit2', key: 'é' })).toBe(1);
  expect(digitRow({ code: 'KeyA', key: 'a' })).toBeNull();
});

test('the dock shows what the server says of the item', async () => {
  const { series } = world(['a', 'b']);
  series.open('s1');
  const html = await renderToString(
    createSSRApp(ItemDock, {
      desk: { state: { snapshot: null } },
      chat: createChat(),
      series,
      session: 's1',
      item: item('a', { detail: { type: 'raw', text: '{"command":"x"}' }, note: 'why' }),
    }),
  );
  expect(html).toContain('a asks');
  expect(html).toContain('1 of 2');
  expect(html).toMatch(/<code[^>]*>a<\/code>/);
  expect(html).toContain('data-testid="item-raw"');
  expect(html).toContain('aria-describedby="item-text item-note"');
  expect(html).toContain('data-testid="option-no"');
});

test('several picks draw one question, with what else the item offers', async () => {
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
    }),
  );
  expect(html).toContain('data-testid="option-q:0:0"');
  expect(html).toContain('data-testid="option-skip"');
  expect(html).toContain('More than one can be picked');
  expect(html).not.toContain('data-testid="ask-form"');
  expect(html).not.toContain('data-testid="option-label:0"');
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
    }),
  );
  expect(html).toContain('It leaks a socket.');
  expect(html).toContain('fix it');
});

test('a held key picks nothing, a held arrow still moves', () => {
  const held = (key: string, repeat = true) => isHeldPick({ key, repeat } as KeyboardEvent);
  expect(['Enter', '1', 'a'].map((key) => held(key))).toEqual([true, true, true]);
  expect(held('ArrowDown')).toBe(false);
  expect(held('Enter', false)).toBe(false);
});

test('a held call reads once: its input leaves out what the line quotes', () => {
  const raw = (input: object) => JSON.stringify(input, null, 2);
  expect(heldCall('runs `ls -a`', raw({ command: 'ls -a' }))).toEqual({
    text: 'runs `ls -a`',
    raw: null,
  });
  expect(heldCall('runs `ls -a`', raw({ command: 'ls -a\n', why: 'look' }))).toEqual({
    text: 'runs `ls -a`',
    raw: 'why: look',
  });
  const two = 'pnpm test # quick check\nrm -rf ~/work';
  expect(heldCall('runs `pnpm test # quick check rm -rf ~/work`', raw({ command: two }))).toEqual({
    text: 'runs',
    raw: two,
  });
  const long = 'echo one\necho two && echo three';
  expect(heldCall('runs `echo one echo…`', raw({ command: long }))).toEqual({
    text: 'runs',
    raw: long,
  });
  expect(heldCall('uses a tool', raw({ count: 2 }))).toEqual({
    text: 'uses a tool',
    raw: raw({ count: 2 }),
  });
  expect(heldCall('uses a tool', 'not JSON')).toEqual({ text: 'uses a tool', raw: 'not JSON' });
});

test("the person's own plan save leaves the item answerable, another one's does not", () => {
  const { series, listed } = world([]);
  const plan = (version: number) =>
    item('p', { detail: { type: 'plan', agent: 'cart' }, version, text: `v${version}` });
  listed.push(plan(1));
  series.open('s1');
  listed[0] = plan(2);
  series.sync();
  expect(series.state.frozen).toBe('changed');
  series.saved('s1', 'cart', 2, 1);
  expect([series.state.frozen, series.state.item?.text]).toEqual([null, 'v2']);
  listed[0] = plan(3);
  series.sync();
  expect(series.state.frozen).toBe('changed');
});

test('the approve option moves to the version the person saved', () => {
  const { series, listed } = world([]);
  const plan = (version: number) => ({
    ...item('p', { detail: { type: 'plan', agent: 'cart' }, version }),
    options: [
      { ...item('p').options[0]!, id: `approve:${version}`, label: `Approve the ${version} steps` },
    ],
  });
  listed.push(plan(1));
  series.open('s1');
  series.saved('s1', 'cart', 2, 1);
  listed[0] = plan(2);
  series.sync();
  expect([series.state.frozen, series.state.option]).toEqual([null, 'approve:2']);
});

test('an own save over the change of somebody else still says the plan changed', () => {
  const { series, listed } = world([]);
  const plan = (version: number) =>
    item('p', { detail: { type: 'plan', agent: 'cart' }, version, text: `v${version}` });
  listed.push(plan(1));
  series.open('s1');
  listed[0] = plan(2);
  series.sync();
  listed[0] = plan(3);
  series.saved('s1', 'cart', 3, 2);
  expect(series.state.frozen).toBe('changed');
  series.saved('s1', 'cart', 2, 1);
  expect(series.state.frozen).toBeNull();
});

test('a plan item with an unsaved edit says its approval waits', async () => {
  const html = await renderToString(
    createSSRApp(ItemDock, {
      desk: { state: { runners: [], snapshot: null } },
      chat: {},
      series: { state: { typed: {} }, textOf: () => '', position: () => ({ at: 1, of: 1 }) },
      session: 's1',
      item: item('a', { type: 'plan' }),
      unsaved: 'here',
    } as never),
  );
  expect(html).toContain('data-testid="item-unsaved"');
});

test('a held call shows what would not be drawn, and never counts it as quoted', () => {
  const hidden = {
    control: ['\u001b', '\\u001b'],
    backspace: ['\u0008', '\\u0008'],
    carriage: ['\r', '\\u000d'],
    zeroWidth: ['\u200b', '\\u200b'],
    direction: ['\u202e', '\\u202e'],
    joiner: ['\u200d', '\\u200d'],
    separator: ['\u2028', '\\u2028'],
    paragraph: ['\u2029', '\\u2029'],
    filler: ['\u3164', '\\u3164'],
    selector: ['\ufe00', '\\ufe00'],
    emojiSelector: ['\ufe0f', '\\ufe0f'],
    farSelector: ['\u{e0101}', '\\u{e0101}'],
    braille: ['\u2800', '\\u2800'],
    noBreakSpace: ['\u00a0', '\\u00a0'],
    wideSpace: ['\u3000', '\\u3000'],
    surrogate: ['\ud800', '\\ud800'],
  } as const;
  for (const [char, shown] of Object.values(hidden)) {
    const command = `ls ${char}x`;
    const held = heldCall(`runs \`${command}\``, JSON.stringify({ command }));
    expect(held.raw).toContain(shown);
    expect(`${held.text}${held.raw}`).not.toContain(char);
    expect(plainLine(`runs \`${command}\``)).toBe(`runs ls ${shown}x`);
  }
  const plain = 'echo é 👩‍💻 ❤\ufe0f ❤\ufe0f\u200d🔥 ✓';
  expect(heldCall(`runs \`${plain}\``, JSON.stringify({ command: plain }))).toEqual({
    text: `runs \`${plain}\``,
    raw: null,
  });
  expect(heldCall('runs `ls`', JSON.stringify({ command: 'ls', why: 'a\nb: c' })).raw).toBe(
    'why: "a\\nb: c"',
  );
});

test('the rows a list cuts are counted, to say how many are below', () => {
  expect(cutBelow([20, 40, 60, 80], 40.5)).toBe(2);
  expect(cutBelow([20, 40], 40)).toBe(0);
});

test('each item of one entry counts, and keeps its place once answered', async () => {
  const { series, listed, later } = world(['a', 'b', 'c']);
  listed[2] = item('c', { agent: 'banner' });
  series.open('s1');
  expect(series.position()).toEqual({ at: 1, of: 3 });
  series.skip();
  expect(series.state.item?.id).toBe('b');
  expect(series.position()).toEqual({ at: 2, of: 3 });
  series.skip();
  expect(series.state.item?.id).toBe('c');
  expect(series.position()).toEqual({ at: 3, of: 3 });
  series.skip();
  expect(series.state.item?.id).toBe('a');
  later();
  await series.reply({ option: 'yes' });
  // The answered one stays counted in the series.
  expect(series.position()).toEqual({ at: 2, of: 3 });
});

test('skipping from a row goes through its items before the next row', () => {
  const { series, listed } = world(['a', 'b', 'c']);
  listed[0] = item('a', { agent: 'banner' });
  series.open('s1', 'b');
  series.skip();
  expect(series.state.item?.id).toBe('c');
});

test('a row opened again is still gone through before the next one', () => {
  const { series, listed } = world(['a', 'b', 'c', 'd']);
  listed[3] = item('d', { agent: 'banner' });
  series.open('s1');
  series.open('s1', 'd');
  series.open('s1', 'a');
  const seen = [1, 2, 3].map(() => {
    series.skip();
    return series.state.item!.id;
  });
  expect(seen).toEqual(['b', 'c', 'd']);
});

test('what waits on nobody opens by its id, and no series walks into it', () => {
  const listed = [item('a'), item('b')];
  const series = createSeries({
    desk: { request: (async () => ({})) as never, refresh: () => Promise.resolve() },
    chat: { keepUnsent: async () => {} },
    items: () => listed,
    aside: () => [item('approved')],
  });
  series.open('s1');
  expect(series.state.ids).toEqual(['a', 'b']);
  series.open('s1', 'approved');
  series.sync();
  expect([series.state.item?.id, series.state.frozen]).toEqual(['approved', null]);
  series.skip();
  series.skip();
  expect(series.state.item?.id).not.toBe('approved');
});

const leaving = (id: string) => item(id, { options: [option(id, { effect: { type: 'leaves' } })] });

test('the next question shows while the reply is still held', async () => {
  const { series, listed, sent, later, hold } = world(['a', 'b']);
  listed.splice(0, 2, leaving('a'), leaving('b'));
  series.open('s1');
  const release = hold();
  const replied = series.reply({ option: 'a' });
  expect([sent, series.state.item?.id, series.position()]).toEqual([[], 'b', { at: 2, of: 2 }]);
  // The 400 ms guard runs from the press.
  void series.reply({ option: 'b' });
  expect(series.state.item?.id).toBe('b');
  later();
  const second = series.reply({ option: 'b' });
  expect(series.state.item).toBeNull();
  release();
  await Promise.all([replied, second]);
  expect([sent.length, series.state.item]).toEqual([2, null]);
});

test('a refused answer comes back with its text and reason, without taking the screen', async () => {
  const { series, listed, notices, kept, hold, refuse } = world(['a', 'b']);
  listed[0] = item('a', { freeTextEffect: { type: 'leaves' } });
  series.open('s1');
  series.write('a', 'ioredis');
  const release = hold();
  refuse({});
  const replied = series.reply({ text: 'ioredis' });
  expect(series.state.item?.id).toBe('b');
  release();
  await replied;
  expect([series.state.item?.id, series.state.error]).toEqual(['b', null]);
  expect([notices, series.textOf('a'), kept]).toEqual([
    ['Not answered, a asks: refused'],
    'ioredis',
    [],
  ]);
  series.skip();
  expect([series.state.item?.id, series.state.error]).toEqual(['a', 'refused']);
});

test('an answer without an effect waits for the reply', async () => {
  const { series, hold } = world(['a', 'b']);
  series.open('s1');
  const release = hold();
  const replied = series.reply({ option: 'yes' });
  expect([series.state.item?.id, series.state.busy]).toEqual(['a', true]);
  release();
  await replied;
  expect(series.state.item?.id).toBe('b');
});

test("the server's next opens once read, when the series had ended, and never over a message", async () => {
  for (const composing of [false, true]) {
    const listed = [leaving('a')];
    const state = {};
    const early = createEarly({
      state,
      online: () => true,
      read: () =>
        queueMicrotask(() => {
          listed.push(leaving('b'));
          early.reading('state')();
          early.reading('sessions')();
        }),
    });
    const series = createSeries({
      desk: {
        early,
        request: (async () => ({ line: null, next: 'b' })) as never,
        refresh: () => Promise.resolve(),
      },
      chat: { keepUnsent: async () => {} },
      composing: () => composing,
      items: () => listed.filter((one) => !hasLeft(state, `s1/${one.id}`)),
    });
    series.open('s1');
    const replied = series.reply({ option: 'a' });
    expect(series.state.item).toBeNull();
    await replied;
    await new Promise((resolve) => setTimeout(resolve));
    expect(series.state.item?.id ?? null).toBe(composing ? null : 'b');
  }
});

test('a text begun beside a chosen option goes to the drafts once the answer is confirmed', async () => {
  const { series, listed, kept } = world(['a', 'b']);
  listed[0] = leaving('a');
  series.open('s1');
  series.write('a', 'not now');
  await series.reply({ option: 'a' });
  await new Promise((resolve) => setTimeout(resolve));
  expect([kept, series.textOf('a')]).toEqual([['not now'], '']);
});

test('the composer is guarded only right after it replaces an answered item', async () => {
  const { series, listed, later } = world(['a']);
  listed[0] = leaving('a');
  series.open('s1');
  expect(series.guarded()).toBe(false);
  const replied = series.reply({ option: 'a' });
  expect(series.guarded()).toBe(true);
  later();
  expect(series.guarded()).toBe(false);
  await replied;
});
