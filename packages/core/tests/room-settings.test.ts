import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createMachineMonitor, rucherPaths } from '@rucher/system';
import { expect, test } from 'vite-plus/test';
import { globalConfigPath, roomSettings, SENSOR_LIMITS, sensorLimits } from '../src/index.ts';
import { tempDirectory, testHome } from './helpers.ts';

const monitor = createMachineMonitor({ sysRoot: tempDirectory('no-sys-') });
const limits = { sensors: { 'sensor.a': { close: 90, brake: 100 } }, ignoredSensors: ['sensor-b'] };
const none = { sensors: {}, ignoredSensors: [] };

function settings(env: NodeJS.ProcessEnv, machine?: object) {
  if (machine) {
    const path = globalConfigPath(rucherPaths(env).config);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ machine }));
  }
  const { sensors, ignoredSensors } = roomSettings(env, monitor);
  return { sensors, ignoredSensors };
}

const inheriting = (value: string) => ({ ...testHome(), [SENSOR_LIMITS]: value });

test('a test home takes the sensor limits it inherits, and passes them on', () => {
  const env = inheriting(JSON.stringify(limits));
  expect(settings(env)).toEqual(limits);
  expect(JSON.parse(sensorLimits(roomSettings(env, monitor)))).toEqual(limits);
});

test("each limit the home's own config gives wins", () => {
  const sensors = { 'sensor-c': { brake: 70 } };
  expect(settings(inheriting(JSON.stringify(limits)), { sensors })).toEqual({
    sensors,
    ignoredSensors: [],
  });
  expect(settings(inheriting(JSON.stringify(limits)), { ignoredSensors: [] })).toEqual({
    sensors: limits.sensors,
    ignoredSensors: [],
  });
});

test('without RUCHER_HOME the variable is not read', () => {
  const root = tempDirectory('real-home-');
  expect(settings({ HOME: root, [SENSOR_LIMITS]: JSON.stringify(limits) })).toEqual(none);
});

test.each([
  '{',
  '3',
  'null',
  '{"sensors":{"sensor-a":{"close":900}}}',
  '{"ignoredSensors":"sensor-a"}',
])('a value that does not read is ignored: %s', (value) => {
  expect(settings(inheriting(value))).toEqual(none);
});

test('no other machine key is taken from it', () => {
  const env = inheriting(JSON.stringify({ points: 99 }));
  expect(roomSettings(env, monitor).points).toBe(roomSettings(testHome(), monitor).points);
});
