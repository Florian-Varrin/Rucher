import { expect, test } from 'vite-plus/test';
import { eventUsage, formatTokens, formatUsage, INSTRUCTIONS } from '../src/index.ts';

test('MCP server instructions stay under the 4096-character cut', () => {
  expect(INSTRUCTIONS.length).toBeLessThan(4096);
});

test('token counts read in k and M', () => {
  expect([formatTokens(950), formatTokens(12_400), formatTokens(2_350_000)]).toEqual([
    '950',
    '12k',
    '2.4M',
  ]);
});

test('usage is read back from an event payload only when it is whole', () => {
  const usage = {
    turns: 3,
    input: 1000,
    cacheRead: 20_000,
    cacheCreation: 500,
    output: 800,
    firstContext: 15_000,
    lastContext: 21_000,
  };
  expect(eventUsage({ payload: { usage } })).toEqual(usage);
  expect(eventUsage({ payload: { usage: { turns: 3 } } })).toBeUndefined();
  expect(formatUsage(usage)).toBe('22k in · 800 out · starts at 15k · 3 turns');
});
