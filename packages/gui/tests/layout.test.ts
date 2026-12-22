import { nextTick } from 'vue';
import { expect, test } from 'vite-plus/test';
import {
  clamp,
  CONFIG_KEY,
  CONFIG_PANELS,
  createLayout,
  lockSelection,
  PANELS,
  readWidths,
  leaveSide,
} from '../src/layout/layout.ts';

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(initial));
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, value),
  };
}

test('widths stay within their bounds', () => {
  expect(clamp('left', 10)).toBe(PANELS.left.min);
  expect(clamp('right', 10_000)).toBe(PANELS.right.max);
  expect(readWidths(memoryStorage({ 'rucher.gui.layout': '{"left":9000,"right":"x"}' }))).toEqual({
    left: PANELS.left.max,
    right: PANELS.right.initial,
  });
  expect(readWidths(memoryStorage({ 'rucher.gui.layout': '{' })).left).toBe(PANELS.left.initial);
});

test('a resize is kept for the next opening, and a reset goes back to the default', async () => {
  const storage = memoryStorage();
  const layout = createLayout(storage);
  layout.resize('left', 300);
  await nextTick();
  expect(createLayout(storage).widths.left).toBe(300);
  layout.reset('left');
  await nextTick();
  expect(createLayout(storage).widths.left).toBe(PANELS.left.initial);
});

test('the config page keeps its own widths, apart from the sessions view', async () => {
  const storage = memoryStorage();
  const config = createLayout(storage, CONFIG_KEY, CONFIG_PANELS);
  expect(config.widths).toEqual({
    left: CONFIG_PANELS.left.initial,
    right: CONFIG_PANELS.right.initial,
  });
  config.resize('right', 10_000);
  await nextTick();
  expect(createLayout(storage, CONFIG_KEY, CONFIG_PANELS).widths.right).toBe(
    CONFIG_PANELS.right.max,
  );
  expect(createLayout(storage).widths.right).toBe(PANELS.right.initial);
});

test('lockSelection disables selection during a drag and restores the previous style', () => {
  const style = { userSelect: 'text', webkitUserSelect: '', cursor: 'pointer' };
  const restore = lockSelection(style);
  expect(style).toEqual({ userSelect: 'none', webkitUserSelect: 'none', cursor: 'col-resize' });
  restore();
  expect(style).toEqual({ userSelect: 'text', webkitUserSelect: '', cursor: 'pointer' });
});

test('hiding a panel that holds the focus moves it to the composer, else to the show button', () => {
  for (const [side, button] of [
    ['left', 'toggle-sessions'],
    ['right', 'toggle-jobs'],
  ] as const) {
    const focused: string[] = [];
    const element = (name: string, shown = true, holds: unknown = null) => ({
      contains: (node: unknown) => node === holds,
      getClientRects: () => (shown ? [{}] : []),
      focus: () => focused.push(name),
    });
    const inside = {};
    const leave = (active: unknown, composer: boolean) => {
      const found: Record<string, unknown[]> = {
        [`panel-${side}`]: [element('panel', true, inside)],
        composer: [element('composer', composer)],
        [button]: [element('hidden', false), element('button')],
      };
      leaveSide(side, {
        activeElement: active,
        querySelectorAll: (selector: string) => found[/"(.*)"/.exec(selector)![1]!] ?? [],
      } as never);
    };
    leave({}, true);
    leave(inside, true);
    leave(inside, false);
    expect(focused).toEqual(['composer', 'button']);
  }
});
