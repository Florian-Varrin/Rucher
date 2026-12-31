import { expect, test } from 'vite-plus/test';
import {
  PATIENCE_MS,
  pointsDecider,
  type PointsState,
  type PointsWaiting,
  ROOM_FULL,
} from '../src/index.ts';

const NOW = PATIENCE_MS * 2;
const state = (over: Partial<PointsState>): PointsState => ({
  total: 8,
  held: 0,
  commands: 0,
  close: undefined,
  bootSlots: 2,
  now: NOW,
  waiting: [],
  ...over,
});
const agent = (key: string, cost: number, over: Partial<PointsWaiting> = {}): PointsWaiting => ({
  key,
  cost,
  since: NOW,
  boot: false,
  ...over,
});
const command = (key: string, cost = 4, waited = 0) =>
  agent(key, cost, { command: true, since: NOW - waited });

test('commands go first, then paused agents, then new ones', () => {
  const waiting = [
    agent('new', 1, { since: 0 }),
    agent('paused', 1, { since: 1, paused: true }),
    command('suite'),
  ];
  const first = pointsDecider(state({ waiting }));
  expect(first.start).toEqual(['suite', 'paused']);
  expect(first.held.get('new')).toBe('a paused agent goes first');

  const full = pointsDecider(state({ held: 6, commands: 1, waiting }));
  expect(full.start).toEqual([]);
  expect(full.held.get('suite')).toBe(ROOM_FULL);
  expect(full.held.get('paused')).toBe('a heavy command goes first');
  expect(full.held.get('new')).toBe('a heavy command goes first');
});

test('an agent starts beside a command when both fit', () => {
  const { start } = pointsDecider(state({ waiting: [agent('new', 4), command('suite')] }));
  expect(start).toEqual(['suite', 'new']);
});

test('the oldest command goes first, and no lighter one passes it', () => {
  const waiting = [command('young', 1, 1000), command('old', 4, 5000)];
  expect(pointsDecider(state({ waiting })).start).toEqual(['old', 'young']);
  const { start, held } = pointsDecider(state({ held: 6, commands: 1, waiting }));
  expect(start).toEqual([]);
  expect(held.get('old')).toBe(ROOM_FULL);
  expect(held.get('young')).toBe('an older heavy command waits for its room');
});

test('the first command starts without free points, the second waits', () => {
  const waiting = [command('one', 4, 2000), command('two', 4, 1000)];
  const { start, held } = pointsDecider(state({ held: 8, waiting }));
  expect(start).toEqual(['one']);
  expect(held.get('two')).toBe(ROOM_FULL);
  // Larger than the total, and with points already over it.
  expect(pointsDecider(state({ total: 2, held: 12, waiting: [command('one', 8)] })).start).toEqual([
    'one',
  ]);
});

test('a command runs beside another when its points are free', () => {
  const waiting = [command('two')];
  expect(pointsDecider(state({ held: 4, commands: 1, waiting })).start).toEqual(['two']);
  expect(pointsDecider(state({ held: 5, commands: 1, waiting })).start).toEqual([]);
});

test('a real limit holds everything, the first command included', () => {
  const waiting = [command('suite'), agent('paused', 1, { paused: true }), agent('new', 1)];
  const { start, held } = pointsDecider(state({ close: 'memory is low', waiting }));
  expect(start).toEqual([]);
  expect([...held.values()]).toEqual(['memory is low', 'memory is low', 'memory is low']);
});

test('a command does not wait for the calm a paused agent needs', () => {
  const waiting = [command('suite'), agent('paused', 1, { paused: true })];
  expect(pointsDecider(state({ calm: false, waiting })).start).toEqual(['suite']);
});

test('an agent larger than the total starts alone', () => {
  const waiting = [agent('large', 8)];
  expect(pointsDecider(state({ total: 2, waiting })).start).toEqual(['large']);
  expect(pointsDecider(state({ total: 2, held: 1, waiting })).start).toEqual([]);
  expect(pointsDecider(state({ total: 2, close: 'memory is low', waiting })).start).toEqual([]);
  const beside = pointsDecider(state({ total: 6, waiting: [...waiting, agent('small', 1)] }));
  expect(beside.start).toEqual(['large']);
});

test('points over the total only keep agents from starting', () => {
  const { start, held } = pointsDecider(state({ held: 11, waiting: [agent('new', 1)] }));
  expect(start).toEqual([]);
  expect(held.get('new')).toBe(ROOM_FULL);
});

test('a paused agent whose command is not counted holds back no other command', () => {
  const waiting = [agent('paused', 4, { paused: true }), command('suite')];
  const first = pointsDecider(state({ held: 5, commands: 0, waiting }));
  expect(first.start).toEqual(['suite']);
  expect(first.held.get('paused')).toBe(ROOM_FULL);
});
