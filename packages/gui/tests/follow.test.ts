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
