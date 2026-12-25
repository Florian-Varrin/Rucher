import { levelCost } from '@rucher/protocol';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  defaultPoints,
  followedSensors,
  loadGlobalConfig,
  machineSettings,
  parseConfig,
  workspaceConfig,
} from '../src/index.ts';

const GIB = 1024 ** 3;
const SIZE = { processors: 22, memory: 62 * GIB };

test.each([
  [22, 62, 8],
  [16, 31, 8],
  [16, 16, 4],
  [8, 15.4, 4],
  [8, 8, 2],
  [4, 64, 2],
])('%i processors and %f GiB give room for %i points', (processors, memory, points) => {
  expect(defaultPoints({ processors, memory: memory * GIB })).toBe(points);
});

test('without a config, the levels, the limits and no ignored sensor', () => {
  const settings = machineSettings(new Map(), SIZE);
  expect(settings).toMatchObject({
    points: 8,
    close: { margin: 8, seconds: 60, availableMemory: 15, cpu: 85 },
    brake: { margin: 4, seconds: 20, availableMemory: 6 },
    ignoredSensors: [],
  });
  expect(settings.levels.map(({ level, points }) => [level, points])).toEqual([
    [1, 1],
    [2, 2],
    [3, 4],
    [4, 8],
  ]);
});

test('the global config sets each value on its own', () => {
  const global = parseConfig(
    {
      machine: {
        points: 12,
        levels: { '3': 'Heavy: a game engine.' },
        close: { seconds: 30 },
        ignoredSensors: ['acpitz'],
      },
    },
    'config.json',
  );
  const settings = machineSettings(global, SIZE);
  expect(settings.points).toBe(12);
  expect(settings.close).toEqual({ margin: 8, seconds: 30, availableMemory: 15, cpu: 85 });
  expect(settings.levels[2]!.description).toBe('Heavy: a game engine.');
  expect(settings.levels[0]!.description).toMatch(/^Light:/);
  expect(settings.ignoredSensors).toEqual(['acpitz']);
});

test('a wrong value is refused with its file and key', () => {
  expect(() => parseConfig({ machine: { levels: { '5': 'x' } } }, 'config.json')).toThrow(
    'config.json: unknown key machine.levels.5',
  );
  expect(() => parseConfig({ machine: { close: { cpu: 120 } } }, 'config.json')).toThrow(
    /config\.json: machine\.close\.cpu:/,
  );
});

test.each([
  [{ close: { margin: 31 } }, 'close.margin: °C under the critical point, from 0 to 30'],
  [{ brake: { margin: 95 } }, 'brake.margin: °C under the critical point, from 0 to 30'],
  [{ close: { seconds: 900 } }, 'close.seconds: seconds, from 0 to 300'],
  [{ close: { cpu: 0.85 } }, 'close.cpu: percent of the processors, from 10 to 100'],
  [{ close: { availableMemory: 0.15 } }, 'close.availableMemory: percent of the memory'],
  [{ brake: { availableMemory: 60 } }, 'brake.availableMemory: percent of the memory'],
])('%j is out of bounds', (machine, message) => {
  expect(() => parseConfig({ machine }, 'config.json')).toThrow(`machine.${message}`);
});

function globalOf(machine: object) {
  const folder = mkdtempSync(join(tmpdir(), 'machine-'));
  writeFileSync(join(folder, 'config.json'), JSON.stringify({ machine }));
  return () => loadGlobalConfig(folder);
}

test.each([
  [{ close: { margin: 3 } }, 'machine.brake.margin (4) must be under machine.close.margin (3)'],
  [{ brake: { margin: 12 } }, 'machine.brake.margin (12) must be under machine.close.margin (8)'],
  [
    { brake: { availableMemory: 20 } },
    'machine.brake.availableMemory (20) must be under machine.close.availableMemory (15)',
  ],
])('%j makes the emergency wider than a close limit', (machine, message) => {
  expect(globalOf(machine)).toThrow(message);
});

test('both memory limits may be off', () => {
  const machine = { close: { availableMemory: 0 }, brake: { availableMemory: 0 } };
  expect(globalOf(machine)).not.toThrow();
});

test('an agent costs at most the whole room', () => {
  expect([levelCost(1, 1), levelCost(2, 1), levelCost(4, 2), levelCost(3, 8)]).toEqual([
    1, 1, 2, 4,
  ]);
});

test('an ignored sensor is read without its spaces', () => {
  const global = parseConfig({ machine: { ignoredSensors: [' acpitz '] } }, 'config.json');
  expect(machineSettings(global, SIZE).ignoredSensors).toEqual(['acpitz']);
});

test('a workspace cannot set the machine', () => {
  expect(() => workspaceConfig({ machine: { points: 2 } }, 'workspace.json')).toThrow(
    'workspace.json: machine is a setting of this computer',
  );
});

test('an ignored sensor is named by its name or its id', () => {
  const sensors = [
    { id: 'thermal_zone0', name: 'acpitz' },
    { id: 'hwmon2/temp1', name: 'coretemp Package id 0' },
  ];
  expect(followedSensors(sensors, ['acpitz'])).toEqual([sensors[1]]);
  expect(followedSensors(sensors, ['hwmon2/temp1'])).toEqual([sensors[0]]);
});
