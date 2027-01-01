import { afterEach, expect, test } from 'vite-plus/test';
import type { ModelInfo } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { LONG } from '../../system/tests/patience.ts';
import { bootHost } from './bare-host.ts';
import { fakeHarness } from './fake-harness.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function grokHarness() {
  const other = fakeHarness();
  return Object.assign(other, {
    id: 'grok-build' as const,
    models: () => Promise.resolve([{ id: 'grok-4.7', default: true, efforts: ['low'] as const }]),
  });
}

test('settings.list offers catalogue models without waiting for a slow harness', async () => {
  let release!: (models: ModelInfo[]) => void;
  const pending = new Promise<ModelInfo[]>((resolve) => {
    release = resolve;
  });
  const host = await bootHost(
    {
      harness: { 'grok-build': { enabled: false } },
      run: { allowed: [{ harness: 'grok-build' }, { harness: 'claude-code', model: 'gone' }] },
    },
    {
      harnessReadTimeoutMs: 30_000,
      otherHarnesses: () => [grokHarness()],
      main: {
        models: () => pending,
      },
    },
  );
  cleanups.push(() => host.stop());
  const client = await connectOrSpawn({
    socketPath: host.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  await client.request('state.subscribe', {});
  const started = Date.now();
  const early = await client.request('settings.list', {});
  expect(Date.now() - started).toBeLessThan(2_000);
  expect(
    early.settings
      .find((row) => row.key === 'run.default')
      ?.choices?.harnesses.find((harness) => harness.id === 'claude-code')?.models,
  ).toEqual([]);
  expect(
    early.settings.find((row) => row.key === 'run.allowed')?.values?.map((choice) => choice.label),
  ).toEqual(expect.arrayContaining(['grok-build (off)', 'claude-code/gone']));

  release([{ id: 'opus', default: true }]);
  await expect
    .poll(
      async () =>
        (await client.request('settings.list', {})).settings
          .find((row) => row.key === 'run.default')
          ?.choices?.harnesses.find((harness) => harness.id === 'claude-code')
          ?.models.map((model) => model.id),
      LONG,
    )
    .toEqual(['opus']);

  const page = await client.request('settings.list', {});
  const run = page.settings.find((row) => row.key === 'run.default');
  expect(
    run?.choices?.harnesses.find((harness) => harness.id === 'claude-code')?.models[0]?.efforts,
  ).toEqual(['low', 'medium', 'high']);
  expect(page.settings.find((row) => row.key === 'run.allowed')?.values).toEqual([
    { value: { harness: 'claude-code', model: 'opus' }, label: 'claude-code/opus' },
    { value: { harness: 'grok-build', model: 'grok-4.7' }, label: 'grok-build/grok-4.7 (off)' },
    { value: { harness: 'grok-build' }, label: 'grok-build (off)' },
    { value: { harness: 'claude-code', model: 'gone' }, label: 'claude-code/gone' },
  ]);
  const written = await client.request('settings.set', {
    key: 'run.allowed',
    value: [{ harness: 'claude-code', model: 'opus' }],
  });
  expect(written.setting.values).toEqual([
    { value: { harness: 'claude-code', model: 'opus' }, label: 'claude-code/opus' },
    { value: { harness: 'grok-build', model: 'grok-4.7' }, label: 'grok-build/grok-4.7 (off)' },
  ]);
  await expect(
    client.request('settings.set', {
      key: 'run.default',
      value: { harness: 'grok-build', model: 'grok-4.7' },
    }),
  ).rejects.toThrow('grok-build is off in Harnesses.');
});
