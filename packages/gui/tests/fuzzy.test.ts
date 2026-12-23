import { expect, test } from 'vite-plus/test';
import { fuzzy, fuzzyPieces } from '../src/shell/fuzzy.ts';

test('letters are found in order, by word starts and pieces of a word', () => {
  expect(fuzzyPieces('sehi', 'session archive')).toBe(2);
  expect(fuzzyPieces('SeArc', 'session archive')).toBe(2);
  expect(fuzzyPieces('cmpct', 'session compact')).not.toBeNull();
  expect(fuzzyPieces('shop api', 'shop / api')).toBe(2);
  expect(fuzzyPieces('éco', 'mode Économe')).toBe(1);
});

test('letters out of order, alone inside words, or too few find nothing', () => {
  expect(fuzzyPieces('hise', 'session archive')).toBeNull();
  expect(fuzzyPieces('eoe', 'session archive')).toBeNull();
  expect(fuzzyPieces('sa', 'session archive')).toBeNull();
  expect(fuzzyPieces('', 'session archive')).toBeNull();
});

test('a piece may be cut short for the rest to be found', () => {
  expect(fuzzyPieces('sesta', 'sesame start')).toBe(2);
});

test('fewer pieces come first, and equals keep their order', () => {
  const names = ['gui improve notes', 'other', 'guides impro', 'guimpro'];
  expect(fuzzy(names, (name) => name, 'guimpro')).toEqual([
    'guimpro',
    'gui improve notes',
    'guides impro',
  ]);
});

test('a long text of repeated letters stays quick', () => {
  const start = performance.now();
  expect(fuzzyPieces(`${'a'.repeat(40)}b`, 'aa '.repeat(60))).toBeNull();
  expect(performance.now() - start).toBeLessThan(1000);
});
