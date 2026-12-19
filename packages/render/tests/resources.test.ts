import { expect, test } from 'vite-plus/test';
import { formatDuration, resourcesLine, resourcesText } from '../src/index.ts';

test('durations read in minutes, hours, then days', () => {
  expect([30, 2400, 4 * 3600, 5400, 3 * 86_400].map(formatDuration)).toEqual([
    '0 min',
    '40 min',
    '4 h',
    '1.5 h',
    '3 d',
  ]);
});

test('the Resources line shows every known part and its limit', () => {
  expect(
    resourcesLine({
      rounds: { used: 1, rounds: 3 },
      elapsedMs: 40 * 60_000,
      timeout: 4 * 3600,
      tokens: { used: 600_000, limit: 2_000_000 },
      context: { tokens: 250_000, compactAt: 367_000 },
    }),
  ).toBe(
    'Resources: rounds sent back 1/3 · 40 min / 4 h · tokens 600k / 2.0M · context 250k / 367k before compaction',
  );
});

test('a part nobody knows is left out, and nothing known gives no line', () => {
  expect(resourcesLine({ elapsedMs: 90 * 60_000, context: { tokens: 250_000 } })).toBe(
    'Resources: 1.5 h · context 250k',
  );
  expect(resourcesText({ elapsedMs: 30_000, timeout: 1800 })).toBe('0 min / 30 min');
  expect(resourcesLine({ elapsedMs: 30_000 })).toBeUndefined();
  expect(resourcesLine({})).toBeUndefined();
});
