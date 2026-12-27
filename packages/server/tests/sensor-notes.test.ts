import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { globalConfigPath, roomSettings } from '@rucher/core';
import { type MachineMonitor, rucherPaths, type SensorReading } from '@rucher/system';
import { SensorNotes } from '../src/sensor-notes.ts';

// No config in this home: the defaults.
const settings = roomSettings({ RUCHER_HOME: join(tmpdir(), 'rucher-no-config') }, {
  reading: () => undefined,
} as unknown as MachineMonitor);
const BOOT = { boot: 1_000_000, bootId: 'first' };
const NEXT_BOOT = { boot: 9_000_000, bootId: 'second' };
const MINUTE = 60_000;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  env = { RUCHER_HOME: mkdtempSync(join(tmpdir(), 'sensors-')) };
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(env.RUCHER_HOME!, { recursive: true, force: true });
});

const sensorA = (temperature: number): SensorReading => ({
  id: 'thermal_zone1',
  name: 'sensor-a',
  temperature,
  critical: 60,
});

const notesOf = (boot = BOOT) => new SensorNotes({ env, boot, log: () => undefined });

function readAll(notes: SensorNotes, sensors: SensorReading[], after = 5000) {
  vi.advanceTimersByTime(after);
  notes.note(
    { at: Date.now(), processors: 8, memory: { total: 1, available: 1 }, sensors },
    settings,
  );
}

const read = (notes: SensorNotes, temperature: number, after?: number) =>
  readAll(notes, [sensorA(temperature)], after);

// Past 56 °C for as long as the emergency takes to start, then away from it for another time.
function time(notes: SensorNotes, peak: number, readings = 5) {
  for (let i = 0; i < readings; i++) read(notes, peak);
  read(notes, 40, 4 * MINUTE);
}

const survived = (notes: SensorNotes) => notes.survived(sensorA(40), [sensorA(40)]);

test('the third time with no shutdown trusts the sensor up to its highest', () => {
  const notes = notesOf();
  time(notes, 68);
  expect(survived(notes)).toBeUndefined();
  time(notes, 71);
  expect(survived(notes)).toBeUndefined();
  time(notes, 65);
  expect(survived(notes)).toBe(71);
});

test('a sensor that comes back soon is past its level the same time', () => {
  const notes = notesOf();
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 5; j++) read(notes, 66);
    read(notes, 40);
  }
  expect(notes.of(sensorA(40), [sensorA(40)])!.times).toBe(0);
});

test('peaks shorter than the emergency takes trust nothing, lasting ones do', () => {
  const notes = notesOf();
  for (const peak of [59, 59, 59]) time(notes, peak, 4);
  expect(notes.of(sensorA(40), [sensorA(40)])).toBeUndefined();
  for (const peak of [59, 59, 59]) time(notes, peak);
  expect(survived(notes)).toBe(59);
});

test('a high value that does not last is not survived', () => {
  const notes = notesOf();
  for (const peak of [66, 66, 66]) time(notes, peak);
  for (let i = 0; i < 5; i++) read(notes, 57);
  read(notes, 140);
  read(notes, 140, 5);
  read(notes, 57);
  read(notes, 40, 4 * MINUTE);
  expect(survived(notes)).toBe(66);
});

test('readings on both sides of a gap do not make a value last', () => {
  const notes = notesOf();
  for (let i = 0; i < 3; i++) {
    read(notes, 66);
    read(notes, 66, MINUTE);
    read(notes, 40, 4 * MINUTE);
  }
  expect(notes.of(sensorA(40), [sensorA(40)])).toBeUndefined();
});

const twin = (id: string, temperature: number): SensorReading => ({
  id,
  name: 'sensor-a',
  temperature,
  critical: 60,
});

test('what is noted by id is forgotten at a reboot, and a missing twin changes nothing', () => {
  const notes = notesOf();
  const both = (hot: number) => [twin('hwmon3/temp1', 40), twin('hwmon4/temp1', hot)];
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < 5; i++) readAll(notes, both(59));
    readAll(notes, both(40), 4 * MINUTE);
  }
  const all = both(40);
  expect(notes.survived(all[1]!, all)).toBe(59);
  expect(notes.survived(all[1]!, [all[1]!])).toBe(59);
  expect(notes.survived(all[0]!, [all[0]!])).toBeUndefined();
  const restarted = notesOf();
  expect(restarted.survived(all[1]!, all)).toBe(59);
  const rebooted = notesOf(NEXT_BOOT);
  expect(rebooted.survived(all[1]!, all)).toBeUndefined();
});

test('notes kept under a name go once another sensor bears it', () => {
  const notes = notesOf();
  for (const peak of [59, 59, 59]) time(notes, peak);
  readAll(notes, [twin('thermal_zone1', 40), twin('thermal_zone2', 40)]);
  expect(survived(notesOf())).toBeUndefined();
});

test('when the notes cannot be written, no older file keeps the sensor trusted', () => {
  const notes = notesOf();
  for (const peak of [66, 66, 66]) time(notes, peak);
  const path = join(rucherPaths(env).state, 'sensors.json');
  mkdirSync(`${path}.tmp`);
  read(notes, 69);
  expect(survived(notes)).toBeUndefined();
  rmSync(`${path}.tmp`, { recursive: true });
  expect(survived(notesOf(NEXT_BOOT))).toBeUndefined();
});

test('a server started on a broken config trusts nothing', () => {
  const notes = notesOf();
  for (const peak of [66, 66, 66]) time(notes, peak);
  const config = globalConfigPath(rucherPaths(env).config);
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, '{');
  env = { ...env };
  expect(survived(notesOf())).toBeUndefined();
});

test('what was noted survives a restart, of the server or of the computer', () => {
  const notes = notesOf();
  for (const peak of [66, 66, 66]) time(notes, peak);
  expect(survived(notesOf())).toBe(66);
  expect(survived(notesOf(NEXT_BOOT))).toBe(66);
});

test('a shutdown while the sensor was past its level clears it', () => {
  const notes = notesOf();
  for (const peak of [66, 66, 66]) time(notes, peak);
  // A single reading is enough to hold it against the sensor.
  read(notes, 69);
  expect(survived(notesOf())).toBe(66);
  expect(survived(notesOf(NEXT_BOOT))).toBeUndefined();
  expect(notesOf(NEXT_BOOT).of(sensorA(40), [sensorA(40)])).toBeUndefined();
});

test('a file that cannot be read trusts nothing', () => {
  const notes = notesOf();
  for (const peak of [66, 66, 66]) time(notes, peak);
  writeFileSync(join(rucherPaths(env).state, 'sensors.json'), '{');
  expect(survived(notesOf())).toBeUndefined();
});

test('another declared limit starts the sensor over', () => {
  const notes = notesOf();
  for (const peak of [66, 66, 66]) time(notes, peak);
  const changed = { ...sensorA(40), critical: 65 };
  expect(notes.survived(changed, [changed])).toBeUndefined();
});
