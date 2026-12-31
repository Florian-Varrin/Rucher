import { machineSettings } from '@rucher/config';
import type { MachineMonitor, MachineReading } from '@rucher/system';
import { expect, test } from 'vite-plus/test';
import {
  limitPassed,
  PATIENCE_MS,
  pauseOrder,
  plainDecider,
  type RoomState,
} from '../src/index.ts';

const state = (over: Partial<RoomState>): RoomState => ({
  free: 8,
  close: undefined,
  bootSlots: 2,
  now: PATIENCE_MS * 2,
  waiting: [],
  ...over,
});

const waiting = (key: string, cost: number, waited = 0, boot = false) => ({
  key,
  cost,
  since: PATIENCE_MS * 2 - waited,
  boot,
});

test('a light one passes a heavy one only while that one has not waited too long', () => {
  const passed = plainDecider(
    state({ free: 2, waiting: [waiting('big', 4), waiting('small', 1)] }),
  );
  expect(passed.start).toEqual(['small']);
  expect(passed.held.get('big')).toBe('the room is full');

  const stuck = plainDecider(
    state({ free: 2, waiting: [waiting('big', 4, PATIENCE_MS), waiting('small', 1)] }),
  );
  expect(stuck.start).toEqual([]);
  expect(stuck.held.get('small')).toBe('an older agent waits for its room');

  // What it waited for freed, the old one goes first.
  const freed = plainDecider(
    state({ free: 4, waiting: [waiting('big', 4, PATIENCE_MS), waiting('small', 1)] }),
  );
  expect(freed.start).toEqual(['big']);
});

test('nothing starts while a limit is close', () => {
  const choices = plainDecider(state({ close: 'memory is low', waiting: [waiting('one', 1)] }));
  expect(choices.start).toEqual([]);
  expect(choices.held.get('one')).toBe('memory is low');
});

test('one that only waits for a boot slot keeps its points and is not told it waits', () => {
  const choices = plainDecider(
    state({
      free: 2,
      bootSlots: 0,
      waiting: [waiting('resumed', 2, 0, true), waiting('launched', 1)],
    }),
  );
  expect(choices.start).toEqual([]);
  expect([...choices.held.keys()]).toEqual(['launched']);
});

function monitor(reading: Partial<MachineReading>, nearFor = 0, heldFor = 0): MachineMonitor {
  const full: MachineReading = {
    at: 0,
    processors: 8,
    memory: { total: 100, available: 50 },
    sensors: [],
    ...reading,
  };
  return {
    start: () => undefined,
    stop: () => undefined,
    sample: () => Promise.resolve(),
    reading: () => full,
    heldFor: () => heldFor,
    aboveFor: () => nearFor,
    track: () => undefined,
    usage: () => [],
    trackCommand: () => {},
    useOf: () => undefined,
    commands: () => [],
    onReading: () => () => undefined,
  };
}

test('a limit is passed by memory at once, by heat and processors once they last', () => {
  const settings = machineSettings(new Map(), { processors: 8, memory: 0 });
  const close = (reading: MachineMonitor, ignoredSensors: string[] = []) =>
    limitPassed(reading, { ...settings, ignoredSensors }, 'close');
  const hot = { sensors: [{ id: 'z', name: 'board', temperature: 84, critical: 90 }] };
  expect(close(monitor({ memory: { total: 100, available: 10 } }))).toBe('memory is low');
  expect(close(monitor(hot, 30_000))).toBeUndefined();
  expect(close(monitor(hot, 60_000))).toBe('board is too hot');
  expect(close(monitor(hot, 60_000), ['board'])).toBeUndefined();
  expect(close(monitor({ cpu: 0.9 }, 0, 60_000))).toBe('the processors are busy');
  expect(close(monitor({ cpu: 0.5 }, 0, 60_000))).toBeUndefined();
});

test('a paused agent waits for calm, holds new ones back, and goes first and alone', () => {
  const queue = [{ ...waiting('paused', 1), paused: true }, waiting('new', 1)];
  const resting = plainDecider(state({ calm: false, waiting: queue }));
  expect(resting.start).toEqual([]);
  expect([...resting.held.keys()]).toEqual(['paused', 'new']);
  expect(plainDecider(state({ waiting: queue })).start).toEqual(['paused']);
});

test('the pause takes what costs most of what is short, then the one started last', () => {
  const gb = 1024 ** 3;
  const one = (agent: number, cpu: number, memory: number, startedAt = 0, idle = false) => ({
    agent,
    cpu,
    memory,
    startedAt,
    idle,
    handedIn: false,
  });
  const running = [
    one(1, 1, 4 * gb),
    one(2, 3, gb, 1),
    one(3, 3.01, gb, 2),
    // Waits for the human, nothing at work.
    one(4, 0, gb / 2, 3, true),
  ];
  expect(pauseOrder(running, 'cpu')).toEqual([3, 2, 1]);
  expect(pauseOrder(running, 'memory')).toEqual([1, 3, 2]);
});

test('what a handed in agent left is taken in an emergency only', () => {
  const left = { agent: 1, cpu: 3, memory: 0, startedAt: 0, idle: true, handedIn: true };
  const working = { agent: 2, cpu: 1, memory: 0, startedAt: 0, idle: false, handedIn: false };
  expect(pauseOrder([left, working], 'cpu')).toEqual([2]);
  expect(pauseOrder([left, working], 'cpu', { emergency: true })).toEqual([1, 2]);
});

test('once calm, a paused agent still goes before older and lighter new ones', () => {
  const paused = { ...waiting('paused', 4), paused: true };
  const older = plainDecider(state({ free: 4, waiting: [waiting('new', 4, 1000), paused] }));
  expect(older.start).toEqual(['paused']);
  const lighter = plainDecider(state({ free: 2, waiting: [paused, waiting('new', 1)] }));
  expect(lighter.start).toEqual([]);
  expect(lighter.held.get('new')).toBe('a paused agent goes first');
});
