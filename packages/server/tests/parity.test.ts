import { PARITY } from '@rucher/protocol';
import { expect, test } from 'vite-plus/test';
import { Runners } from '../src/runners.ts';

test('each runner action of the parity table is a method of the runners', () => {
  for (const [method, { action }] of Object.entries(PARITY)) {
    if (!action?.startsWith('runners.')) continue;
    const name = action.slice('runners.'.length) as keyof Runners;
    expect(typeof Runners.prototype[name], `${method}: ${action}`).toBe('function');
  }
});
