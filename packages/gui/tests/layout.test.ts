import { nextTick } from 'vue';
import { expect, test } from 'vite-plus/test';
import { clamp, createLayout, PANELS, readWidths } from '../src/layout/layout.ts';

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
