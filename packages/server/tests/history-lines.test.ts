import { expect, test } from 'vite-plus/test';
import type { AgentLine } from '@rucher/core';
import { mergeAgentLines } from '../src/history-lines.ts';

const line = (id: string, at: string): AgentLine => ({
  id,
  session: 's',
  agent: 'ttl',
  text: id,
  at,
  job: null,
});
const entry = (id: string, at: string | null) => ({ id, at });

const lines = [line('l1', '10:00'), line('l2', '10:05'), line('l3', '10:12'), line('l4', '10:20')];
const ids = (merged: { id: string }[]) => merged.map((one) => one.id);

test('the newest page takes the lines from its first entry on, each after the entry before it', () => {
  const merged = mergeAgentLines([entry('m2', '10:03'), entry('m3', '10:10')], lines, {
    start: 1,
    total: 3,
    count: 2,
    nextAt: null,
  });
  expect(ids(merged)).toEqual(['m2', 'l2', 'm3', 'l3', 'l4']);
});

test('the first page of a conversation also takes what happened before its first entry', () => {
  const merged = mergeAgentLines([entry('m1', '10:03')], lines, {
    start: 0,
    total: 3,
    count: 1,
    nextAt: '10:10',
  });
  expect(ids(merged)).toEqual(['l1', 'm1', 'l2']);
});

test('an older page stops where the entry after it begins, and an empty conversation has them all', () => {
  const older = mergeAgentLines([entry('m1', '10:01'), entry('m2', '10:03')], lines, {
    start: 1,
    total: 5,
    count: 2,
    nextAt: '10:10',
  });
  expect(ids(older)).toEqual(['m1', 'm2', 'l2']);
  expect(ids(mergeAgentLines([], lines, { start: 0, total: 0, count: 0, nextAt: null }))).toEqual([
    'l1',
    'l2',
    'l3',
    'l4',
  ]);
  expect(mergeAgentLines([], lines, { start: 3, total: 5, count: 0, nextAt: null })).toEqual([]);
});

test('an entry with no time stays where it is', () => {
  const merged = mergeAgentLines([entry('m1', '10:01'), entry('m2', null)], lines, {
    start: 0,
    total: 2,
    count: 2,
    nextAt: null,
  });
  expect(ids(merged)).toEqual(['l1', 'm1', 'm2', 'l2', 'l3', 'l4']);
});

import { mainHistory } from '../src/history-lines.ts';

type Entry = { id: string; at: string | null };
const conversation: Entry[] = [entry('m1', '10:01'), entry('m2', '10:03'), entry('m3', '10:10')];

function reader(entries: Entry[]) {
  return async (query: { limit: number; afterMax?: number; before?: string; after?: string }) => {
    const cursor = query.before ?? query.after;
    const found = cursor === undefined ? -1 : entries.findIndex((one) => one.id === cursor);
    if (query.before !== undefined) {
      const start = Math.max(0, found - query.limit);
      return { messages: entries.slice(start, found), start, total: entries.length };
    }
    if (query.after !== undefined) {
      return {
        messages: entries.slice(found + 1, found + 1 + (query.afterMax ?? query.limit)),
        start: found + 1,
        total: entries.length,
      };
    }
    const start = Math.max(0, entries.length - query.limit);
    return { messages: entries.slice(start), start, total: entries.length };
  };
}

test('an agent line as the after cursor continues from the entry it follows, with the lines after it', async () => {
  const { messages } = await mainHistory(
    reader(conversation),
    lines,
    { limit: 50, after: 'l2' },
    50,
  );
  expect(ids(messages)).toEqual(['m3', 'l3', 'l4']);
  const fromEnd = await mainHistory(reader(conversation), lines, { limit: 50, after: 'l4' }, 50);
  expect(fromEnd.messages).toEqual([]);
});

test('an agent line as the before cursor ends the page at the entry it follows', async () => {
  const { messages } = await mainHistory(
    reader(conversation),
    lines,
    { limit: 50, before: 'l2' },
    50,
  );
  expect(ids(messages)).toEqual(['l1', 'm1', 'm2']);
});

test('before pages over agent lines keep their lower bound and repeat nothing', async () => {
  const first = await mainHistory(reader(conversation), lines, { limit: 1, before: 'l3' }, 50);
  expect(ids(first.messages)).toEqual(['m3']);
  const older = await mainHistory(reader(conversation), lines, { limit: 1, before: 'm3' }, 50);
  expect(ids(older.messages)).toEqual(['m2', 'l2']);
  const all = [...ids(older.messages), ...ids(first.messages)];
  expect(new Set(all).size).toBe(all.length);
});

test('an empty page before an agent line keeps the real total', async () => {
  const early = [line('l0', '09:00')];
  const { page } = await mainHistory(reader(conversation), early, { limit: 5, before: 'l0' }, 50);
  expect(page.total).toBe(3);
});
