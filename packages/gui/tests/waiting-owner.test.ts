import { expect, test } from 'vite-plus/test';
import type { PendingItem } from '@rucher/protocol';
import { entriesOf, itemOf } from '../src/desk/jobs.ts';

const item = (id: string, who?: 'owner' | 'human') =>
  ({ id, ...(who ? { expected: { who, why: '' } } : {}) }) as PendingItem;

test('what is left to the job owner makes no row, even when the server lists no entry', () => {
  const items = [item('a', 'owner'), item('b', 'human'), item('c')];
  expect(entriesOf(items, []).map((entry) => entry.id)).toEqual(['b', 'c']);
});

test('of an agent’s items, the user’s is the one shown', () => {
  const of = (id: string, who: 'owner' | 'human') => ({ ...item(id, who), agent: 'look' });
  expect(itemOf([of('a', 'owner'), of('b', 'human')], 'look')?.id).toBe('b');
  expect(itemOf([of('a', 'owner')], 'look')?.id).toBe('a');
});
