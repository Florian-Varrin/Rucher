import type { Level } from '@rucher/protocol';
import { expect, test } from 'vite-plus/test';
import {
  type AgentPoints,
  COMMAND_POINTS,
  FALL_MS,
  followPoints,
  pointsOnCommand,
  RISE_MS,
  startPoints,
  type Usage,
} from '../src/index.ts';

const GIB = 1024 ** 3;
const STEP = 5000;
const busy = (cpu: number, gib = 0): Usage => ({ cpu, memory: gib * GIB });

// An agent read every 5 seconds on a fake clock.
function agent(level: Level, start: AgentPoints = startPoints(level, 0)) {
  let held = start;
  let now = start.readAt;
  const read = (usage: Usage | undefined, commanding = false) => {
    now += STEP;
    held = followPoints(held, { now, level, usage, commanding });
    return held.points;
  };
  return {
    read,
    during(ms: number, usage: Usage | undefined, commanding = false) {
      for (let spent = 0; spent < ms; spent += STEP) read(usage, commanding);
      return held.points;
    },
    sleep: (ms: number) => void (now += ms),
    command: () => void (held = pointsOnCommand(held, now)),
    get points() {
      return held.points;
    },
    get told() {
      return { start: held.start, why: held.why };
    },
  };
}

test('an agent starts with the points of its level', () => {
  expect(([1, 2, 3, 4] as const).map((level) => startPoints(level, 0).points)).toEqual([
    1, 2, 4, 8,
  ]);
});

test('a machine pause gives back the larger of its level and its last points', () => {
  expect(startPoints(2, 0, 8).points).toBe(8);
  expect(startPoints(3, 0, 1).points).toBe(4);
});

test('a 10 s peak changes nothing, even one after another', () => {
  const one = agent(1);
  for (let round = 0; round < 10; round += 1) {
    expect(one.during(10_000, busy(20))).toBe(1);
    expect(one.during(5000, busy(0))).toBe(1);
  }
});

test('a lasting use goes up one step at a time, to 8 at most', () => {
  const one = agent(1);
  expect(one.during(RISE_MS, busy(20))).toBe(1);
  expect(one.read(busy(20))).toBe(2);
  expect(one.during(RISE_MS - STEP, busy(20))).toBe(2);
  expect(one.read(busy(20))).toBe(4);
  expect(one.during(RISE_MS, busy(20))).toBe(8);
  expect(one.during(RISE_MS * 4, busy(40))).toBe(8);
});

test('a point is 2 threads or 4 GiB, the larger of the two', () => {
  const settled = (usage: Usage) => agent(1).during(RISE_MS * 5, usage);
  expect(settled(busy(2, 4))).toBe(1);
  expect(settled(busy(2.1))).toBe(2);
  expect(settled(busy(0, 4.1))).toBe(2);
  expect(settled(busy(3, 17))).toBe(8);
});

test('a calm agent loses one step after 2 minutes under it, and keeps 1 point', () => {
  const one = agent(3);
  expect(one.during(FALL_MS, busy(0.1))).toBe(4);
  expect(one.read(busy(0.1))).toBe(2);
  expect(one.during(FALL_MS - STEP, busy(0.1))).toBe(2);
  expect(one.read(busy(0.1))).toBe(1);
  expect(one.during(FALL_MS * 3, busy(0))).toBe(1);
});

test('a use between two steps keeps the higher one, and work in between starts the fall again', () => {
  expect(agent(3).during(FALL_MS * 3, busy(5))).toBe(4);
  const one = agent(3);
  one.during(FALL_MS - STEP, busy(0));
  one.read(busy(6));
  expect(one.during(FALL_MS, busy(0))).toBe(4);
  expect(one.read(busy(0))).toBe(2);
});

test('time without readings counts for nothing', () => {
  const one = agent(1);
  one.read(busy(20));
  one.sleep(60 * 60_000);
  expect(one.read(busy(20))).toBe(1);
  const calm = agent(3);
  calm.read(busy(0));
  calm.sleep(60 * 60_000);
  expect(calm.read(busy(0))).toBe(4);
  const back = agent(1);
  back.during(RISE_MS, busy(20));
  back.sleep(-60 * 60_000);
  expect(back.read(busy(20))).toBe(1);
});

test('an agent that cannot be measured has the points of its level', () => {
  expect(agent(3).during(FALL_MS * 3, undefined)).toBe(4);
  const fallen = agent(3);
  fallen.during(FALL_MS * 3, busy(0));
  expect(fallen.read(undefined)).toBe(1);
  expect(fallen.during(20_000, undefined)).toBe(4);
});

test('the first reading, without processor, takes nothing from a paused agent', () => {
  const one = agent(1, startPoints(1, 0, 8));
  expect(one.read({ memory: 0 })).toBe(8);
  expect(one.read(busy(0))).toBe(8);
});

test('an agent goes down to 1 point as it asks for a command, then up again by the usual rule', () => {
  const one = agent(4);
  one.read(busy(16));
  one.command();
  expect(one.points).toBe(1);
  expect(one.during(FALL_MS, busy(0.1), true)).toBe(1);
  expect(one.during(RISE_MS, busy(4), true)).toBe(1);
  expect(one.read(busy(4), true)).toBe(2);
});

test('an agent that cannot be measured keeps 1 point for the time of its command', () => {
  const one = agent(3);
  one.command();
  expect(one.during(60_000, undefined, true)).toBe(1);
  expect(one.read(undefined)).toBe(4);
});

test('what it started with stays, with the cause of the last change', () => {
  const one = agent(3);
  expect(one.told).toEqual({ start: 4, why: undefined });
  one.during(RISE_MS + STEP, busy(12, 4));
  expect([one.points, one.told]).toEqual([8, { start: 4, why: 'cpu' }]);
  one.during(FALL_MS + STEP, busy(1, 1));
  expect(one.told).toEqual({ start: 4, why: 'calm' });
  one.command();
  expect(one.told).toEqual({ start: 4, why: 'command' });
  one.during(RISE_MS + STEP, busy(1, 7), true);
  expect([one.points, one.told]).toEqual([2, { start: 4, why: 'memory' }]);
  // Already at 1 point, a command changes nothing.
  const calm = agent(1);
  calm.command();
  expect(calm.told.why).toBeUndefined();
  expect(startPoints(1, 0, 4)).toMatchObject({ start: 4, why: 'paused' });
});

test('a heavy command takes 4 points by default', () => {
  expect(COMMAND_POINTS).toBe(4);
});
