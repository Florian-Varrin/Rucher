import { expect, test } from 'vite-plus/test';
import { RUN_TAG_PATTERN, runTag } from '../src/index.ts';

test('a run tag drops what nobody knows and shortens the harness and the model', () => {
  expect(runTag({})).toBeNull();
  expect(runTag({ harness: null, model: null, effort: null })).toBeNull();
  expect(runTag({ harness: 'claude-code' })).toBe('cc');
  expect(runTag({ harness: 'claude-code', effort: 'high' })).toBe('cc·high');
  expect(
    runTag({ harness: 'claude-code', model: 'claude-sonnet-4-6-20260101', effort: 'max' }),
  ).toBe('cc·sonnet-4-6·max');
  expect(
    runTag({ harness: 'claude-code', context: 'cold', model: 'sonnet', effort: 'medium' }),
  ).toBe('cc·cold·sonnet·medium');
  expect(runTag({ harness: 'claude-code', context: null, model: 'sonnet' })).toBe('cc·sonnet');
  expect(runTag({ harness: 'grok-build', model: 'grok-4' })).toBe('gb·grok-4');
  expect(runTag({ model: 'opus[1m]' })).toBe('opus[1m]');
});

test('the run tag pattern finds a tag that starts with a harness', () => {
  expect(RUN_TAG_PATTERN.exec('x cc·opus·high y')?.[0]).toBe('cc·opus·high');
  expect(RUN_TAG_PATTERN.exec('x cc·fork·opus·high y')?.[0]).toBe('cc·fork·opus·high');
  expect(RUN_TAG_PATTERN.exec('x gb y')?.[0]).toBe('gb');
});
