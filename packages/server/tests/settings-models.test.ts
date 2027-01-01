import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import type { ModelInfo } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { rucherPaths } from '@rucher/system';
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

test('the Machine page shows the brake learned for a sensor', async () => {
  const sensor = { id: 'z', name: 'board', temperature: 50, critical: 90 };
  const host = await bootHost(undefined, {
    machine: {
      start: () => undefined,
      stop: () => undefined,
      sample: () => Promise.resolve(),
      reading: () => ({
        at: Date.now(),
        processors: 8,
        memory: { total: 100, available: 50 },
        sensors: [sensor],
      }),
      heldFor: () => 0,
      aboveFor: () => 0,
      track: () => undefined,
      trackCommand: () => undefined,
      usage: () => [],
      useOf: () => undefined,
      commands: () => [],
      onReading: () => () => undefined,
    },
    before: (env) => {
      const state = rucherPaths(env).state;
      mkdirSync(state, { recursive: true });
      const note = { declared: 90, level: 86, times: 3, survived: 95 };
      writeFileSync(join(state, 'sensors.json'), JSON.stringify({ sensors: { board: note } }));
    },
  });
  cleanups.push(() => host.stop());
  const client = await connectOrSpawn({
    socketPath: host.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  await client.request('state.subscribe', {});
  const page = await client.request('settings.list', {});
  expect(page.settings.find((row) => row.key === 'machine.sensors')?.value).toEqual([
    expect.objectContaining({ id: 'z', brake: '95 (learned)' }),
  ]);
});

test('a sensor whose twin has dropped out is still written under its id', async () => {
  const sensor = { id: 'z', name: 'board', temperature: 50, critical: 90 };
  const sensors = [sensor, { ...sensor, id: 'y' }];
  const host = await bootHost(undefined, {
    machine: {
      start: () => undefined,
      stop: () => undefined,
      sample: () => Promise.resolve(),
      reading: () => ({
        at: Date.now(),
        processors: 8,
        memory: { total: 100, available: 50 },
        sensors,
      }),
      heldFor: () => 0,
      aboveFor: () => 0,
      track: () => undefined,
      trackCommand: () => undefined,
      usage: () => [],
      useOf: () => undefined,
      commands: () => [],
      onReading: () => () => undefined,
    },
  });
  cleanups.push(() => host.stop());
  const client = await connectOrSpawn({
    socketPath: host.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  await client.request('state.subscribe', {});
  await client.request('settings.list', {});
  sensors.pop();
  const { setting } = await client.request('settings.set', {
    key: 'machine.sensors',
    value: [{ sensor: 'board', id: 'z', ignored: true }],
  });
  expect(setting.value).toEqual([expect.objectContaining({ id: 'z', ignored: true })]);
  const config = join(rucherPaths(host.env).config, 'config.json');
  expect(JSON.parse(readFileSync(config, 'utf8')).machine).toEqual({ ignoredSensors: ['z'] });
});
