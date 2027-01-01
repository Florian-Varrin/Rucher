import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  computedLimit,
  followedSensors,
  limitPercent,
  mostOffered,
  loadGlobalConfig,
  machineProblems,
  machineSettings,
  sensorLevel,
  sensorProblem,
  suggestedLimits,
  parseConfig,
  workspaceConfig,
} from '../src/index.ts';

const GIB = 1024 ** 3;
const SIZE = { processors: 22, memory: 61 * GIB };

test.each([
  [22, 61, 11],
  [8, 15.5, 4],
  [16, 31, 8],
  [4, 7.7, 2],
  [2, 2, 2],
  [64, 256, 32],
])('%i processors and %f GiB give room for %i points', (processors, memory, points) => {
  expect(computedLimit({ processors, memory: memory * GIB })).toBe(points);
});

test.each([
  [7, 7],
  [40, 40],
  ['1%', 2],
  ['50%', 5],
  ['100%', 11],
  ['119%', 13],
  ['125%', 13],
])('machine.points %s on a computed limit of 11 gives %i', (set, points) => {
  const global = parseConfig({ machine: { points: set } }, 'config.json');
  expect(machineSettings(global, SIZE)).toMatchObject({ points, computed: 11 });
});

test.each(['0%', '126%', '50', '12.5%', 1.5, 0])('machine.points %s is refused', (points) => {
  expect(() => parseConfig({ machine: { points } }, 'config.json')).toThrow(
    'config.json: machine.points: a positive whole number, or a percentage from "1%" to "125%"',
  );
});

test('a share gives back its points, and 125 % is the most offered', () => {
  expect([8, 10, 11, 13].map((points) => limitPercent(points, 11))).toEqual([73, 91, 100, 119]);
  expect([2, 4, 11].map(mostOffered)).toEqual([2, 5, 13]);
});

test('without a config, the levels, the limits and no ignored sensor', () => {
  const settings = machineSettings(new Map(), SIZE);
  expect(settings).toMatchObject({
    points: 11,
    computed: 11,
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
        ignoredSensors: ['board'],
      },
    },
    'config.json',
  );
  const settings = machineSettings(global, SIZE);
  expect(settings.points).toBe(12);
  expect(settings.close).toEqual({ margin: 8, seconds: 30, availableMemory: 15, cpu: 85 });
  expect(settings.levels[2]!.description).toBe('Heavy: a game engine.');
  expect(settings.levels[0]!.description).toMatch(/^Light:/);
  expect(settings.ignoredSensors).toEqual(['board']);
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

test('an ignored sensor is read without its spaces', () => {
  const global = parseConfig({ machine: { ignoredSensors: [' board '] } }, 'config.json');
  expect(machineSettings(global, SIZE).ignoredSensors).toEqual(['board']);
});

test('a workspace cannot set the machine', () => {
  expect(() => workspaceConfig({ machine: { points: 2 } }, 'workspace.json')).toThrow(
    'workspace.json: machine is a setting of this computer',
  );
});

test('an ignored sensor is named by its name or its id', () => {
  const sensors = [
    { id: 'thermal_zone0', name: 'board' },
    { id: 'hwmon2/temp1', name: 'sensor-a core 0' },
  ];
  expect(followedSensors(sensors, ['board'])).toEqual([sensors[1]]);
  expect(followedSensors(sensors, ['hwmon2/temp1'])).toEqual([sensors[0]]);
});

const BOARD = { id: 'thermal_zone0', name: 'board', critical: 90 };
const BARE = { id: 'hwmon1/temp1', name: 'sensor-a' };

function settingsOf(sensors: Record<string, { close?: number; brake?: number }>) {
  return machineSettings(parseConfig({ machine: { sensors } }, 'config.json'), SIZE);
}

const levels = (sensor: typeof BOARD | typeof BARE, settings: ReturnType<typeof settingsOf>) =>
  (['close', 'brake'] as const).map((stage) => sensorLevel(sensor, settings, stage)?.at);

test('an override is found by name or by id, the id first', () => {
  expect(levels(BOARD, settingsOf({}))).toEqual([82, 86]);
  expect(levels(BOARD, settingsOf({ board: { close: 70, brake: 80 } }))).toEqual([70, 80]);
  expect(levels(BOARD, settingsOf({ thermal_zone0: { close: 71, brake: 81 } }))).toEqual([71, 81]);
  expect(levels(BOARD, settingsOf({ board: { brake: 99 }, thermal_zone0: { brake: 95 } }))).toEqual(
    [82, 95],
  );
});

test('a limit given alone leaves the other to the declared one', () => {
  expect(levels(BOARD, settingsOf({ board: { close: 70 } }))).toEqual([70, 86]);
  expect(levels(BOARD, settingsOf({ board: { brake: 95 } }))).toEqual([82, 95]);
});

test('a sensor that declares no limit is followed only where the config gives one', () => {
  expect(levels(BARE, settingsOf({}))).toEqual([undefined, undefined]);
  expect(levels(BARE, settingsOf({ 'sensor-a': { close: 60, brake: 70 } }))).toEqual([60, 70]);
  expect(levels(BARE, settingsOf({ 'sensor-a': { brake: 70 } }))).toEqual([undefined, 70]);
});

test('brake not above close is a config error that names the sensor', () => {
  const global = parseConfig(
    { machine: { sensors: { 'sensor.a': { close: 80, brake: 80 } } } },
    'config.json',
  );
  expect(machineProblems(global)).toEqual([
    'machine.sensors.sensor.a: brake (80 °C) must be above close (80 °C)',
  ]);
});

test('once the declared limit fills the other, a wrong order is named and the lower one holds', () => {
  const low = settingsOf({ board: { brake: 75 } });
  expect(sensorProblem(BOARD, low)).toBe(
    'machine.sensors.board: brake (75 °C) must be above close (82 °C)',
  );
  expect(levels(BOARD, low)).toEqual([82, 75]);
  const high = settingsOf({ board: { close: 89 } });
  expect(sensorProblem(BOARD, high)).toContain('machine.sensors.board');
  expect(levels(BOARD, high)).toEqual([82, 86]);
});

test('an override that is not in °C is refused', () => {
  expect(() => settingsOf({ board: { brake: 500 } })).toThrow('°C, from 20 to 150');
});

test('what was survived raises the declared emergency only, never an override', () => {
  const brake = (settings: ReturnType<typeof settingsOf>, survived: number) =>
    sensorLevel(BOARD, settings, 'brake', survived)!.at;
  expect(brake(settingsOf({}), 93)).toBeGreaterThan(93);
  expect(brake(settingsOf({}), 93)).toBeLessThan(93.001);
  expect(sensorLevel(BOARD, settingsOf({}), 'close', 93)!.at).toBe(82);
  expect(brake(settingsOf({ board: { brake: 88 } }), 93)).toBe(88);
  expect(brake(settingsOf({ board: { close: 70 } }), 93)).toBe(86);
});

test('the learned raise stops at the ceiling, never under the declared level', () => {
  const brake = (critical: number, survived: number) =>
    sensorLevel({ ...BOARD, critical }, settingsOf({}), 'brake', survived)!;
  expect(brake(107, 130).most).toBe(105);
  expect(brake(107, 130).at).toBeCloseTo(105, 2);
  // Declares 106 as its emergency level.
  expect(brake(110, 108)).toEqual({ at: 106, most: 110 });
});

test('a suggestion stays near what was survived and never above the ceiling', () => {
  const settings = settingsOf({});
  expect(suggestedLimits(56, 71.5, settings)).toEqual({ close: 69, brake: 73 });
  expect(suggestedLimits(56, 130, settings)).toEqual({ close: 101, brake: 105 });
  expect(suggestedLimits(108, 110, settings)).toBeUndefined();
});
