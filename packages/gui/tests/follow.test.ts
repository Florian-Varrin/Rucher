import { expect, test } from 'vite-plus/test';
import { createFollow } from '../src/chat/follow.ts';

test('follows until the reader scrolls up, and again near the bottom', () => {
  const follow = createFollow();
  expect(follow.follows()).toBe(true);
  follow.scrolled({ scrollHeight: 1000, scrollTop: 100, clientHeight: 300 });
  expect(follow.follows()).toBe(false);
  follow.scrolled({ scrollHeight: 1000, scrollTop: 670, clientHeight: 300 });
  expect(follow.follows()).toBe(true);
});

test('a reset follows again', () => {
  const follow = createFollow();
  follow.scrolled({ scrollHeight: 1000, scrollTop: 0, clientHeight: 300 });
  follow.reset();
  expect(follow.follows()).toBe(true);
});

test('a window that shrinks does not leave the bottom', () => {
  const follow = createFollow();
  follow.scrolled({ scrollHeight: 1000, scrollTop: 400, clientHeight: 600 });
  follow.scrolled({ scrollHeight: 1200, scrollTop: 500, clientHeight: 300 });
  expect(follow.follows()).toBe(true);
  follow.scrolled({ scrollHeight: 1200, scrollTop: 450, clientHeight: 300 });
  expect(follow.follows()).toBe(false);
});

test('a line opened at the bottom stays where it is, however small its detail', () => {
  for (const detail of [20, 400]) {
    const follow = createFollow();
    follow.scrolled({ scrollHeight: 1000, scrollTop: 700, clientHeight: 300 });
    follow.toggled({ scrollHeight: 1000 + detail, scrollTop: 700, clientHeight: 300 });
    expect(follow.follows()).toBe(false);
    follow.toggled({ scrollHeight: 1000, scrollTop: 700, clientHeight: 300 });
    expect(follow.follows()).toBe(true);
  }
});

test('a composer that grows does not leave the bottom', () => {
  const follow = createFollow();
  follow.scrolled({ scrollHeight: 1000, scrollTop: 700, clientHeight: 300 });
  follow.scrolled({ scrollHeight: 1000, scrollTop: 700, clientHeight: 150 });
  expect(follow.follows()).toBe(true);
});

test('a reader who scrolled up is not pulled down by a resize or a toggled line', () => {
  const follow = createFollow();
  follow.scrolled({ scrollHeight: 1000, scrollTop: 700, clientHeight: 300 });
  follow.scrolled({ scrollHeight: 1000, scrollTop: 200, clientHeight: 300 });
  follow.scrolled({ scrollHeight: 1200, scrollTop: 260, clientHeight: 200 });
  expect(follow.follows()).toBe(false);
  follow.toggled({ scrollHeight: 1500, scrollTop: 260, clientHeight: 200 });
  expect(follow.follows()).toBe(false);
});

test('a box made wider under streaming text keeps following, though the position moves up', () => {
  const follow = createFollow();
  const box = (scrollHeight: number, scrollTop: number, clientWidth: number) => ({
    scrollHeight,
    scrollTop,
    clientHeight: 300,
    clientWidth,
  });
  follow.scrolled(box(2000, 1700, 500));
  // The text unwraps and more arrives before the scroll event is read.
  follow.scrolled(box(1600, 1200, 900));
  expect(follow.follows()).toBe(true);
  follow.scrolled(box(1600, 1100, 900));
  expect(follow.follows()).toBe(false);
});

test("the thread's own move to the end is not the reader moving up", () => {
  const follow = createFollow();
  const box = (scrollHeight: number, scrollTop: number) => ({
    scrollHeight,
    scrollTop,
    clientHeight: 300,
  });
  follow.scrolled(box(2000, 1700));
  follow.placed(box(1500, 1200));
  follow.scrolled(box(1700, 1200));
  expect(follow.follows()).toBe(true);
});
