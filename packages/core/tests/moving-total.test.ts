import { expect, test } from 'vite-plus/test';
import {
  followTotal,
  OTHERS_MS,
  REGAIN_MS,
  startTotal,
  type TotalReading,
  type Usage,
} from '../src/index.ts';

const GIB = 1024 ** 3;
const STEP = 5000;
const SIZE = { processors: 22, memory: 61 * GIB };
const others = (cpu: number, gib = 0): Usage => ({ cpu, memory: gib * GIB });

// A machine read every 5 seconds on a fake clock.
function machine(limit = 10, size = SIZE, heated?: number) {
  let now = 0;
  let state = startTotal(limit, now, heated);
  const read = (over: Partial<TotalReading> = {}) => {
    now += STEP;
    state = followTotal(state, { now, limit, size, others: others(0), hot: [], ...over });
    return state.total;
  };
  return {
    read,
    during(ms: number, over: Partial<TotalReading> = {}) {
      for (let spent = 0; spent < ms; spent += STEP) read(over);
      return state.total;
    },
    sleep: (ms: number) => void (now += ms),
    get reasons() {
      return state.reasons;
    },
  };
}

const settled = (use: Usage, limit = 10, size = SIZE) =>
  machine(limit, size).during(OTHERS_MS * 3, { others: use });

test('other programs take their points off the machine, not off the limit', () => {
  expect(settled(others(2))).toBe(10);
  expect(settled(others(8))).toBe(7);
  expect(settled(others(0, 32))).toBe(7);
  // The smaller of the two results.
  expect(settled(others(8, 40))).toBe(5);
});

test('a limit above the machine is what they are taken off', () => {
  const small = { processors: 8, memory: 16 * GIB };
  expect(settled(others(4), 10, small)).toBe(8);
  // What always runs beside Rucher takes no whole point.
  expect(settled(others(0.5, 3), 10, small)).toBe(10);
});

test('other programs lower the total only after a minute, to what they left all along', () => {
  const one = machine();
  expect(one.during(OTHERS_MS, { others: others(8) })).toBe(10);
  expect(one.reasons).toEqual({});
  expect(one.read({ others: others(20) })).toBe(7);
  expect(one.reasons).toEqual({ others: 'cpu' });

  const peaks = machine();
  for (let round = 0; round < 10; round += 1) {
    peaks.during(OTHERS_MS - STEP, { others: others(20) });
    expect(peaks.read()).toBe(10);
  }
});

test('the reason says what is short', () => {
  const one = machine();
  one.during(OTHERS_MS * 2, { others: others(2, 40) });
  expect(one.reasons).toEqual({ others: 'memory' });
});

const UNKNOWN = [undefined, { memory: 0 }];

test('the reason follows what is short once the total settles on it', () => {
  const one = machine();
  expect(one.during(OTHERS_MS * 2, { others: others(16) })).toBe(3);
  expect(one.reasons).toEqual({ others: 'cpu' });
  expect(one.during(REGAIN_MS * 3, { others: others(0, 40) })).toBe(5);
  expect(one.reasons).toEqual({ others: 'memory' });
  // A peak that leaves as little processor does not change it.
  one.read({ others: others(12, 40) });
  expect(one.reasons).toEqual({ others: 'memory' });
  one.during(OTHERS_MS * 2, { others: others(16, 40) });
  expect(one.reasons).toEqual({ others: 'cpu' });
});

test('programs never measured lower nothing, and heat gives its points back', () => {
  for (const unknown of UNKNOWN) {
    const one = machine();
    expect(one.during(OTHERS_MS * 3, { others: unknown })).toBe(10);
    expect(one.read({ others: unknown, hot: ['close'] })).toBe(8);
    expect(one.during(REGAIN_MS * 2 + STEP, { others: unknown })).toBe(10);
  }
});

test('one missed reading in 11 does not keep the total up', () => {
  for (const unknown of UNKNOWN) {
    const one = machine();
    for (let round = 0; round < 3; round += 1) {
      one.during(STEP * 10, { others: others(16) });
      one.read({ others: unknown });
    }
    expect(one.read({ others: others(16) })).toBe(3);
  }
});

test('one missed reading does not start the calm again', () => {
  const one = machine();
  one.read({ hot: ['close'] });
  one.during(REGAIN_MS / 2);
  one.read({ others: undefined });
  expect(one.during(REGAIN_MS / 2)).toBe(9);
});

test('a lasting failure after a fall gives nothing back until a measured calm', () => {
  for (const unknown of UNKNOWN) {
    const one = machine();
    expect(one.during(OTHERS_MS * 2, { others: others(16) })).toBe(3);
    expect(one.during(REGAIN_MS * 5, { others: unknown })).toBe(3);
    expect(one.reasons).toEqual({ others: 'cpu' });
    expect(one.during(REGAIN_MS)).toBe(3);
    expect(one.read()).toBe(4);
  }
});

test('while the others cannot be measured, only what heat took comes back', () => {
  for (const unknown of UNKNOWN) {
    const one = machine();
    expect(one.during(OTHERS_MS * 2, { others: others(8) })).toBe(7);
    expect(one.read({ others: others(8), hot: ['close'] })).toBe(5);
    expect(one.reasons).toEqual({ heat: true, others: 'cpu' });
    expect(one.during(REGAIN_MS * 10, { others: unknown })).toBe(7);
    expect(one.reasons).toEqual({ others: 'cpu' });
  }
});

test('what the others take is known even while heat holds the total lower', () => {
  const one = machine();
  one.read({ hot: ['close', 'brake'] });
  one.during(OTHERS_MS * 2, { others: others(8), hot: ['close'] });
  expect(one.during(REGAIN_MS * 10, { others: undefined })).toBe(7);
});

test('unmeasured time does not count as use by other programs', () => {
  const one = machine();
  one.read({ others: others(16) });
  one.during(OTHERS_MS * 2, { others: undefined });
  expect(one.read({ others: others(16) })).toBe(10);
});

test('heat and a new limit still count while the others cannot be measured', () => {
  const one = machine();
  one.read();
  expect(one.read({ others: undefined, hot: ['close'] })).toBe(8);
  expect(one.read({ others: undefined, limit: 6 })).toBe(6);
  expect(one.reasons).toEqual({});
});

test('each heat limit passed takes 2 points at once, and only as it is passed', () => {
  const one = machine();
  expect(one.read({ hot: ['close'] })).toBe(8);
  expect(one.during(REGAIN_MS * 2, { hot: ['close'] })).toBe(8);
  expect(one.read({ hot: ['close', 'brake'] })).toBe(6);
  expect(one.read({ hot: ['close'] })).toBe(6);
  expect(one.reasons).toEqual({ heat: true });
  one.read();
  expect(one.read({ hot: ['close'] })).toBe(4);
});

test('the total comes back 1 point every 3 calm minutes, up to its limit', () => {
  const one = machine();
  one.read({ hot: ['close'] });
  expect(one.during(REGAIN_MS)).toBe(8);
  expect(one.read()).toBe(9);
  expect(one.reasons).toEqual({ heat: true });
  expect(one.during(REGAIN_MS - STEP)).toBe(9);
  expect(one.read()).toBe(10);
  expect(one.reasons).toEqual({});
  expect(one.during(REGAIN_MS * 3)).toBe(10);
});

test('it comes back no further than what other programs leave, which is then the reason', () => {
  const one = machine();
  one.read({ hot: ['close', 'brake'] });
  expect(one.during(REGAIN_MS * 4, { others: others(8) })).toBe(7);
  expect(one.reasons).toEqual({ others: 'cpu' });
});

test('a machine still hot stays a reason beside other programs', () => {
  const one = machine();
  one.during(OTHERS_MS * 2, { hot: ['close'], others: others(12) });
  expect(one.reasons).toEqual({ heat: true, others: 'cpu' });
});

test('it never goes under 2 points, nor over a smaller limit', () => {
  expect(settled(others(22, 60))).toBe(2);
  const hot = machine(3);
  expect(hot.read({ hot: ['close', 'brake'] })).toBe(2);
  const single = machine(1);
  expect(single.read({ hot: ['close', 'brake'] })).toBe(1);
  expect(single.during(REGAIN_MS * 2)).toBe(1);
});

test('time without readings counts for nothing', () => {
  const pressed = machine();
  pressed.read({ others: others(20) });
  pressed.sleep(60 * 60_000);
  expect(pressed.read({ others: others(20) })).toBe(10);
  const calm = machine();
  calm.read({ hot: ['close'] });
  calm.read();
  calm.sleep(60 * 60_000);
  expect(calm.read()).toBe(8);
});

test('a new limit counts at once, a lowered total still comes back slowly', () => {
  const full = machine();
  expect(full.read({ limit: 12 })).toBe(12);
  expect(full.read({ limit: 6 })).toBe(6);
  const lowered = machine();
  lowered.read({ hot: ['close'] });
  expect(lowered.read({ limit: 12 })).toBe(8);
  expect(lowered.read({ limit: 6 })).toBe(6);
  expect(lowered.reasons).toEqual({});
});

test('a total that heat had lowered starts lowered, and comes back by calm minutes', () => {
  const heated = machine(10, SIZE, 6);
  // Still hot: not lowered twice for it.
  expect(heated.read({ hot: ['close'] })).toBe(6);
  expect(heated.during(REGAIN_MS)).toBe(6);
  expect(heated.read()).toBe(7);
  expect(heated.during(REGAIN_MS * 3)).toBe(10);
  expect(startTotal(10, 0, 6).reasons).toEqual({ heat: true });
  expect(startTotal(5, 0, 6)).toEqual(startTotal(5, 0));
});
