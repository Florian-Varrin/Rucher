import { expect, test } from 'vite-plus/test';
import { RoomViewSchema } from '@rucher/protocol';
import snapshot from '@rucher/protocol/fixtures/state.snapshot.json' with { type: 'json' };
import { commandLine, commandLines, type RoomData, roomView } from '../src/index.ts';

const EMPTY: RoomData = {
  computed: 8,
  used: 0,
  total: 8,
  limit: 8,
  agents: [],
  waits: [],
  commands: [],
};
const view = (data: Partial<RoomData>) => roomView({ ...EMPTY, ...data });
const agent = (id: number, now: number, name = `a${id}`) => ({
  id,
  name,
  session: SHOP,
  now,
  start: now,
});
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

test('the room is told in shares of the machine that add up to its limit', () => {
  const told = (data: Partial<RoomData>) => {
    const { shares, text, gauge } = view(data);
    const sum = Object.values(shares!).reduce((all, share) => all + share, 0);
    return { ...shares, sum, end: gauge!.end, text };
  };
  expect(told({ used: 3 })).toMatchObject({ reserved: 38, free: 62, sum: 100, end: 100 });
  expect(told({ used: 3 }).text).toBe('38% reserved, 62% free');
  expect(told({ used: 3, total: 5, limit: 7, lowered: { heat: true } }).text).toBe(
    '38% reserved, 25% free, 25% held back, 12% kept free by your setting · reduced, it got hot',
  );
  // A small and a large machine.
  expect(told({ computed: 2, used: 1, total: 2, limit: 2 })).toMatchObject({
    reserved: 50,
    free: 50,
    sum: 100,
  });
  expect(told({ computed: 96, used: 13, total: 70, limit: 96 })).toMatchObject({ sum: 100 });
  // Set above the machine, by an offer or by hand.
  expect(told({ computed: 11, used: 4, total: 13, limit: 13 })).toMatchObject({ sum: 118 });
  expect(told({ used: 1, total: 24, limit: 24 })).toMatchObject({ sum: 300, end: 300 });
});

test('more held than the room has leaves nothing free', () => {
  const over = view({ used: 13 });
  expect(over.shares).toEqual({ reserved: 100, free: 0, heldBack: 0, keptFree: 0 });
  expect(over.gauge).toEqual({ text: 'full', state: 'full', end: 100 });
  expect(over.text).toBe('100% reserved, nothing free');
  // Over what is offered now, under the limit: less is held back.
  expect(view({ used: 6, total: 4 }).shares).toEqual({
    reserved: 75,
    free: 0,
    heldBack: 25,
    keptFree: 0,
  });
});

test('the gauge is tight from 85 % of the room, or when something waits for room', () => {
  const gauge = (data: Partial<RoomData>) =>
    view({ computed: 20, total: 20, limit: 20, ...data }).gauge;
  expect(gauge({ used: 16 })).toMatchObject({ text: '80% reserved', state: 'normal' });
  expect(gauge({ used: 17 })).toMatchObject({ text: '85% reserved', state: 'tight' });
  expect(gauge({ used: 20 })).toMatchObject({ text: 'full', state: 'full' });
  const wait = { id: 1, points: 4 };
  expect(gauge({ used: 2, waits: [wait] })!.state).toBe('normal');
  expect(gauge({ used: 2, waits: [{ ...wait, reason: 'memory is low' }] })!.state).toBe('tight');
});

test('a lowered total says why, and that nothing is stopped', () => {
  const reduced = (lowered: RoomData['lowered']) =>
    view({ total: 4, ...(lowered ? { lowered } : {}) }).reduced;
  expect(reduced({ heat: true })).toEqual({
    short: 'reduced, it got hot',
    text: 'The machine got hot. Nothing is stopped, and the room comes back by itself.',
  });
  expect(reduced({ others: 'cpu' })!.short).toBe('reduced, other programs are busy');
  expect(reduced({ others: 'memory' })!.text).toContain('using the memory');
  expect(reduced(undefined)!.short).toBe('reduced');
  expect(view({}).reduced).toBeUndefined();
});

test('before the machine is read, no share is given', () => {
  const told = view({ computed: undefined, agents: [agent(1, 4)] });
  expect(told.shares).toBeUndefined();
  expect(told.gauge).toBeUndefined();
  expect(told.agents[0]).not.toHaveProperty('share');
});

test('an agent says its share, and why it is heavy', () => {
  const told = (now: number, start: number, why?: 'cpu' | 'calm' | 'paused') =>
    view({ agents: [{ ...agent(1, now), start, ...(why ? { why } : {}) }] }).agents[0]!;
  expect(told(2, 2)).toMatchObject({ share: 25, text: '25% reserved' });
  expect(told(2, 2)).not.toHaveProperty('heavy');
  expect(told(4, 4).text).toBe('heavy: the load it started with · 50% reserved');
  expect(told(8, 2, 'cpu').heavy).toEqual({ word: 'very heavy', reason: 'more processor use' });
  expect(told(4, 2, 'calm').heavy!.reason).toBe('more processor or memory use');
  expect(told(4, 8, 'calm').heavy!.reason).toBe('less than it started with');
  expect(told(4, 4, 'calm').heavy!.reason).toBe('the load it started with');
  expect(told(4, 4, 'paused').heavy!.reason).toBe('kept from before a pause');
});

test('each wait gains one sentence with its reason', () => {
  const said = (data: Partial<RoomData>, reason?: string, reduced = false) =>
    view({
      ...data,
      waits: [{ id: 9, points: 4, reduced, ...(reason === undefined ? {} : { reason }) }],
    }).waits[0]!.text;
  const full = 'the room is full';
  const two = { agents: [agent(1, 4), agent(2, 8)] };
  expect(said(two, full)).toBe('Waiting for room: 2 heavy agents are running.');
  expect(said({ agents: [agent(1, 4), agent(2, 1)] }, full)).toBe(
    'Waiting for room: 1 heavy agent is running.',
  );
  const mixed = { agents: [agent(1, 4, 'cache-layer')], commands: [TESTS] };
  expect(said(mixed, full)).toBe('Waiting for room: cache-layer and pnpm test are heavy.');
  expect(said({ commands: [TESTS] }, full)).toBe('Waiting for room: a heavy command is running.');
  expect(said({}, full)).toBe('Waiting for room: the room is full.');
  expect(said(two, `${full}: cart waits for you`)).toBe(
    'Waiting for room: 2 heavy agents are running; cart waits for you.',
  );
  expect(said({ total: 4, lowered: { heat: true } }, full, true)).toBe(
    'Waiting for room: room is reduced, the machine got hot.',
  );
  expect(said({ total: 4, lowered: { others: 'cpu' } }, full, true)).toBe(
    'Waiting for room: room is reduced, other programs are busy.',
  );
  // Light ones hold most of it.
  const light = Array.from({ length: 12 }, (_, index) => agent(index + 2, 1));
  expect(said({ agents: [agent(1, 4), ...light] }, full)).toBe(
    'Waiting for room: the room is full.',
  );
  // One that only waits for the human is not counted as running.
  const cart = { ...agent(1, 4, 'cart'), forHuman: true };
  expect(said({ agents: [cart] }, `${full}: cart waits for you`)).toBe(
    'Waiting for room: cart waits for you.',
  );
  expect(said({ agents: [cart, agent(2, 8)] }, `${full}: cart waits for you`)).toBe(
    'Waiting for room: 1 heavy agent is running; cart waits for you.',
  );
  expect(view({ agents: [cart] }).agents[0]).not.toHaveProperty('forHuman');
  expect(said(two, 'memory is low')).toBe('Waiting for room: memory is low.');
  expect(said(two)).toBe('Waiting for its turn to start.');
  const command = { ...TESTS, id: 'b', state: 'waiting' as const, reason: full };
  expect(view({ commands: [TESTS, command] }).commands[1]!.text).toContain(
    'Waiting for room: another heavy command is running.',
  );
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
  expect(commands.map(({ wait }) => wait)).toEqual([
    undefined,
    'Waiting for room: another heavy command is running.',
  ]);
  expect(commandLines(commands, NOW, SHOP.id)).toEqual([
    'Heavy commands',
    '  ⏳ pnpm test · cart · heavy · 50% · running · 3 min',
    '  🕐 pnpm build [2J && ls · the session · heavy · 50% · Waiting for room: another heavy command is running.',
  ]);
  expect(commandLine(commands[0]!, NOW, 'another')).toContain('pnpm test · shop · cart');
  expect(commandLines([], NOW)).toEqual([]);
});

test('the check of an apply says so', () => {
  const check = { ...TESTS, check: 'apply', command: 'pnpm check' } as const;
  const commit = { ...check, id: 'd4', check: 'commit' } as const;
  const orphan = { ...check, id: 'c3', agent: null };
  const { commands } = view({ commands: [check, orphan, commit] });
  expect(commands.map(({ text }) => text)).toEqual([
    'apply check of cart · heavy · 50% · running',
    'apply check · heavy · 50% · running',
    'check before the commit · heavy · 50% · running',
  ]);
  expect(commands.map(({ whose }) => whose)).toEqual([
    'apply check of cart',
    'apply check',
    'check before the commit',
  ]);
});

test('the fixture reads as the server would word it', () => {
  const room = RoomViewSchema.parse(snapshot.response.result.room);
  expect(roomView({ ...room, computed: 10 })).toEqual(room);
});
