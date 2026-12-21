import { expect, test } from 'vite-plus/test';
import {
  type Box,
  chunkSize,
  DEFAULT_ROW_PX,
  holdAnchor,
  rowPx,
  type Scroller,
  spacerPx,
  takeAnchor,
} from '../src/chat/paging.ts';

test('the spacer stands for the entries not loaded, at the height measured so far', () => {
  expect(rowPx(0, 0)).toBe(DEFAULT_ROW_PX);
  expect(rowPx(2000, 0)).toBe(DEFAULT_ROW_PX);
  expect(rowPx(0, 100)).toBe(DEFAULT_ROW_PX);
  expect(rowPx(3000, 100)).toBe(30);
  expect(spacerPx(null, 30)).toBe(0);
  expect(spacerPx(0, 30)).toBe(0);
  expect(spacerPx(1200, 30)).toBe(36_000);
});

test('the chunk follows how deep the reader dragged into the spacer, between 100 and 1000', () => {
  expect(chunkSize(0, 40)).toBe(100);
  expect(chunkSize(-500, 40)).toBe(100);
  expect(chunkSize(40 * 80, 40)).toBe(130);
  expect(chunkSize(40 * 500, 40)).toBe(550);
  expect(chunkSize(40 * 5000, 40)).toBe(1000);
});

// A scroller 600 px high holding rows at the given tops, whose rects follow its scroll position.
function scene(rows: { top: number; height: number }[], scrollTop = 0, scrollHeight = 5000) {
  const scroller: Scroller = {
    scrollTop,
    scrollHeight,
    getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
  };
  const boxes = rows.map((row, index) => ({
    index,
    moved: 0,
    getBoundingClientRect() {
      const top = row.top + this.moved - scroller.scrollTop;
      return { top, bottom: top + row.height };
    },
  }));
  return { scroller, boxes };
}

test('the row the reader sees keeps its place when rows come in above it', () => {
  const { scroller, boxes } = scene(
    [
      { top: 1000, height: 100 },
      { top: 1112, height: 100 },
    ],
    900,
  );
  const anchor = takeAnchor(scroller, boxes);
  expect(anchor?.element).toBe(boxes[0]);
  expect(anchor?.top).toBe(100);
  boxes.forEach((box) => (box.moved = 2400));
  scroller.scrollHeight += 2400;
  holdAnchor(scroller, anchor);
  expect(scroller.scrollTop).toBe(3300);
  expect(boxes[0]!.getBoundingClientRect().top).toBe(100);
});

test('a reader above every row, in the spacer, keeps the scroll position as it is', () => {
  const { scroller, boxes } = scene([{ top: 3000, height: 100 }], 100);
  expect(takeAnchor(scroller, boxes)).toBeNull();
  holdAnchor(scroller, null);
  expect(scroller.scrollTop).toBe(100);
});

test('a row replaced meanwhile falls back to the growth of the content', () => {
  const { scroller, boxes } = scene([{ top: 1000, height: 100 }], 900, 5000);
  const anchor = takeAnchor(scroller, boxes as Box[]);
  (boxes[0] as Box).isConnected = false;
  scroller.scrollHeight = 5800;
  holdAnchor(scroller, anchor);
  expect(scroller.scrollTop).toBe(1700);
});
