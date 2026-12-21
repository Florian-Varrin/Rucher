import { runTag as renderRunTag } from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import { runTag } from '../src/desk/status.ts';

test('the desk run tag reads as the status pane one', () => {
  const runs = [
    {},
    { harness: 'claude-code' },
    { harness: 'claude-code', model: 'claude-opus-4-5-20251101', effort: 'high' },
    { harness: 'grok-build', model: 'grok-4', effort: null },
    { harness: 'other', model: 'opus[1m]' },
    { model: 'sonnet', effort: 'low' },
    { harness: 'claude-code', context: 'fork', model: 'sonnet', effort: 'medium' },
  ];
  for (const run of runs) expect(runTag(run)).toBe(renderRunTag(run));
});
