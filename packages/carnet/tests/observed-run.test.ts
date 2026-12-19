import { expect, test } from 'vite-plus/test';
import { observedColumns } from '../src/index.ts';

test('an observed run replaces the model and effort, but a kept model stays', () => {
  const row = { model: 'opus', effort: null };
  expect(observedColumns(row, { model: 'claude-opus-4-5' })).toEqual({
    model: 'claude-opus-4-5',
    effort: null,
  });
  expect(observedColumns(row, { model: 'claude-opus-4-5', keepModel: true })).toBeUndefined();
  expect(observedColumns({ model: null, effort: null }, { model: 'm', keepModel: true })).toEqual({
    model: 'm',
    effort: null,
  });
  expect(observedColumns(row, { effort: 'high' })).toEqual({ model: 'opus', effort: 'high' });
  expect(observedColumns({ model: 'opus', effort: 'high' }, { effort: 'high' })).toBeUndefined();
});
