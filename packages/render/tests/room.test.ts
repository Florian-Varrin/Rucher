import { expect, test } from 'vite-plus/test';
import { RoomViewSchema } from '@rucher/protocol';
import snapshot from '@rucher/protocol/fixtures/state.snapshot.json' with { type: 'json' };
import {
  commandLine,
  commandLines,
  forceCommandQuestion,
  type RoomData,
  roomView,
} from '../src/index.ts';

const EMPTY: RoomData = { used: 0, total: 8, limit: 8, agents: [], waits: [], commands: [] };
const NOW = new Date('2026-12-06T10:00:00.000Z');
const SHOP = { id: '0f8c1a2e-5b7d', name: 'shop' };
const TESTS = {
  id: 'a1',
  session: SHOP,
  agent: { id: 13, name: 'cart' },
  command: 'pnpm test',
  points: 4,
  state: 'running',
  since: '2026-12-06T09:57:00.000Z',
} as const;

test('the room says its total, and why it is under the limit', () => {
  const told = (data: Partial<RoomData>) => roomView({ ...EMPTY, ...data }).text;
  expect(told({ used: 6 })).toBe('6 of 8 points used');
  expect(told({ used: 1, total: 1, limit: 1 })).toBe('1 of 1 point used');
  expect(told({ used: 6, limit: 10, lowered: { heat: true } })).toBe(
    '6 of 8 points used · limit 10, lowered: the machine was hot',
  );
  expect(told({ limit: 10, lowered: { heat: true, others: 'cpu' } })).toBe(
    '0 of 8 points used · limit 10, lowered: the machine was hot, other programs use the processors',
  );
  expect(told({ limit: 10, lowered: { others: 'memory' } })).toContain('use the memory');
});

test('an agent says its points, those it started with and why they last changed', () => {
  const told = (now: number, start: number, why?: 'cpu' | 'command') =>
    roomView({ ...EMPTY, agents: [{ id: 1, now, start, ...(why ? { why } : {}) }] }).agents[0]!
      .text;
  expect(told(2, 2)).toBe('2 points');
  expect(told(4, 2, 'cpu')).toBe('4 points, 2 at the start · last change: more processor use');
  expect(told(1, 4, 'command')).toBe(
    '1 point, 4 at the start · last change: its heavy command holds its own points',
  );
});

test('a wait says what it needs and the reason it was given', () => {
  const waits = [
    { id: 1, points: 4, reason: 'a heavy command goes first' },
    { id: 2, points: 1 },
  ];
  expect(roomView({ ...EMPTY, waits }).waits.map(({ text }) => text)).toEqual([
    'needs 4 points: a heavy command goes first',
    'needs 1 point',
  ]);
});

test('a heavy command says whose it is, its state and for how long', () => {
  const waiting = {
    ...TESTS,
    id: 'b2',
    agent: null,
    command: 'pnpm build\n\u001b[2J && ls',
    state: 'waiting',
    since: '2026-12-06T09:59:30.000Z',
    reason: 'the room is full',
  } as const;
  const { commands } = roomView({ ...EMPTY, commands: [TESTS, waiting] });
  expect(commandLines(commands, NOW, SHOP.id)).toEqual([
    'Heavy commands',
    '  ⏳ pnpm test · cart · 4 points · running · 3 min',
    '  ⏸ pnpm build [2J && ls · the session · 4 points · waiting: the room is full',
  ]);
  expect(commandLine(commands[0]!, NOW, 'another')).toContain('pnpm test · shop · cart');
  expect(commandLines([], NOW)).toEqual([]);
});

test('the check of an apply says so, and what may be forced asks first', () => {
  const check = { ...TESTS, check: 'apply', command: 'pnpm check' } as const;
  const commit = { ...check, id: 'd4', check: 'commit' } as const;
  const orphan = { ...check, id: 'c3', agent: null };
  const { commands } = roomView({ ...EMPTY, commands: [check, orphan, commit] });
  expect(commands.map(({ text }) => text)).toEqual([
    'apply check of cart · 4 points · running',
    'apply check · 4 points · running',
    'check before the commit · 4 points · running',
  ]);
  const asked = (one: Parameters<typeof forceCommandQuestion>[0]) =>
    forceCommandQuestion(one, 'the room is full').split('?')[0];
  expect(asked(TESTS)).toBe('Start this command of cart now');
  expect(asked({ ...TESTS, agent: null })).toBe('Start this command of the session now');
  expect(asked(check)).toBe('Start the apply check of cart now');
  expect(asked(commit)).toBe('Start the check before the commit now');
});

test('the fixture reads as the server would word it', () => {
  const room = RoomViewSchema.parse(snapshot.response.result.room);
  expect(roomView(room)).toEqual(room);
});
