import { expect, test } from 'vite-plus/test';
import { sameReason } from '../src/code/same-reason.ts';

const refused = (leaf: string) =>
  `git worktree add -b rucher/cart/${leaf} /run/worktrees/cart/${leaf} failed`;

test('only the suffix of a worktree and its branch is left out', () => {
  expect(sameReason(refused('csv-a1b2'), refused('csv-z9y8'), 'cart')).toBe(true);
  expect(sameReason(refused('csv-a1b2'), refused('tsv-a1b2'), 'cart')).toBe(false);
  expect(sameReason('git does not know feature/a', 'git does not know origin/b', 'cart')).toBe(
    false,
  );
  expect(sameReason('src/date-util differs', 'src/date-time differs', 'cart')).toBe(false);
});
