import type { CarnetStore } from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import { hooks } from '../src/run.ts';
import type { MainChannel } from '../src/server.ts';

test('the stop hook never holds a main, whatever the store says', () => {
  const store = {
    forSession: () => {
      throw new Error('the store must not be read for a main');
    },
  } as unknown as CarnetStore;
  expect(hooks(store, {} as MainChannel).stop('s1', undefined)).toBeUndefined();
});
