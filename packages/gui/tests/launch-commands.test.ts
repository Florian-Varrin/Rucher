import { expect, test } from 'vite-plus/test';
import { launchActions } from '../src/launch/commands.ts';

test('the palette launches each kind and each workflow with its pick preset', () => {
  expect(launchActions([{ name: 'plan' }], [{ name: 'feature' }])).toEqual([
    { id: 'launch-kind-plan', label: 'Launch plan', pick: 'plan' },
    { id: 'launch-workflow-feature', label: 'Launch workflow feature', pick: 'feature' },
  ]);
  expect(launchActions([], [])).toEqual([]);
});
