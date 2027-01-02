import type { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import {
  addPointsChange,
  askHeavyCommand,
  endHeavyCommand,
  endLoadWait,
  heatedTotal,
  listCommandsOnCode,
  listHeavyCommands,
  listLoadWaits,
  listPointsChanges,
  LOAD_JOURNAL_KEEP_DAYS,
  type LoadReading,
  type LoadState,
  type LoadWorst,
  loseLoadWaits,
  noteLoadWaits,
  openHeavyCommands,
  openLoadWaits,
  purgeLoadJournal,
  setHeavyCommandCode,
  startHeavyCommand,
  startLoadWait,
  transaction,
} from '../src/index.ts';
import { databaseAt, testContext } from './jobs-helpers.ts';

const GIB = 1024 ** 3;
const START = Date.parse('2026-12-01T10:00:00.000Z');
const DAY = 24 * 60 * 60;
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();

function journal() {
  const db = databaseAt();
  const clock = { at: at(0) };
  return { db, ctx: testContext(db, clock), goTo: (seconds: number) => (clock.at = at(seconds)) };
}

const reading = (cpu: number, temperature: number, available = 20): LoadReading => ({
  cpu,
  processors: 16,
  memory: { total: 32 * GIB, available: available * GIB },
  sensors: [{ id: 'k10', name: 'Tctl', temperature }],
});

const state = (over: Partial<LoadState> = {}): LoadState => ({
  reading: reading(0.2, 50),
  holders: [{ kind: 'agent', id: 7, name: 'pay', points: 8 }],
  total: 8,
  ceiling: 10,
  ...over,
});

const worst = (cpu: number, temperature: number, available = 20): LoadWorst => ({
  cpu,
  availableMemory: available * GIB,
  temperatures: { k10: temperature },
});

const FULL = 'the room is full';
const AGENT = { session: 's1', agent: 3, agentName: 'cart', command: null, points: 4 };
const OTHER = { ...AGENT, agent: 4, agentName: 'ship' };

const count = (db: DatabaseSync, table: string) =>
  Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n);

const written = (db: DatabaseSync) => Number(db.prepare('SELECT total_changes() AS n').get()!.n);

test('a wait keeps each reason with the reading, the points, the total and the ceiling', () => {
  const { ctx, goTo } = journal();
  const id = startLoadWait(ctx, AGENT, FULL, state());
  goTo(10);
  const hot = state({ reading: reading(0.9, 96), total: 6 });
  noteLoadWaits(ctx, hot, [{ id, reason: 'Tctl is too hot' }]);
  goTo(20);
  noteLoadWaits(ctx, state(), [{ id, reason: FULL }]);
  goTo(30);
  const free = state({ reading: reading(0.1, 45), holders: [] });
  endLoadWait(ctx, id, 'started', free);

  expect(listLoadWaits(ctx)).toEqual([
    {
      id,
      ...AGENT,
      startedAt: at(0),
      endedAt: at(30),
      outcome: 'started',
      end: free,
      steps: [
        { ...state(), at: at(0), reason: FULL, worst: worst(0.2, 50) },
        { ...hot, at: at(10), reason: 'Tctl is too hot', worst: worst(0.9, 96) },
        { ...state(), at: at(20), reason: FULL, worst: worst(0.2, 50) },
      ],
    },
  ]);
});

test('a sensor keeps the critical point it declares', () => {
  const { ctx } = journal();
  const sensors = [
    { id: 'k10', name: 'Tctl', temperature: 96, critical: 100 },
    { id: 'nvme', name: 'Composite', temperature: 40 },
  ];
  startLoadWait(ctx, AGENT, FULL, state({ reading: { ...reading(0.2, 0), sensors } }));
  expect(listLoadWaits(ctx)[0]!.steps[0]!.reading!.sensors).toEqual(sensors);
});

test('a reading that only moves the worst values writes nothing until the minute ends', () => {
  const { db, ctx, goTo } = journal();
  const id = startLoadWait(ctx, AGENT, FULL, state());
  const waits = [{ id, reason: FULL }];
  const before = written(db);
  goTo(5);
  noteLoadWaits(ctx, state({ reading: reading(0.95, 60, 4) }), waits);
  goTo(10);
  noteLoadWaits(ctx, state({ reading: reading(0.1, 88) }), waits);
  goTo(15);
  noteLoadWaits(ctx, state({ reading: null }), waits);
  expect(written(db)).toBe(before);
  expect(listLoadWaits(ctx)[0]!.steps).toMatchObject([{ worst: worst(0.95, 88, 4) }]);

  goTo(60);
  noteLoadWaits(ctx, state({ reading: reading(0.3, 55) }), waits);
  expect(listLoadWaits(ctx)[0]!.steps).toMatchObject([
    { at: at(0), reading: reading(0.2, 50), worst: worst(0.95, 88, 4) },
    { at: at(60), reading: reading(0.3, 55), worst: worst(0.3, 55) },
  ]);
  const kept = db.prepare('SELECT worst FROM load_moments ORDER BY id').all();
  expect(kept.map((row) => JSON.parse(row.worst as string))).toEqual([worst(0.95, 88, 4), null]);
});

test('all that waits shares one moment per reading', () => {
  const { db, ctx, goTo } = journal();
  const ids = [3, 4, 5].map((agent) => startLoadWait(ctx, { ...AGENT, agent }, FULL, state()));
  expect(count(db, 'load_moments')).toBe(1);
  goTo(60);
  noteLoadWaits(
    ctx,
    state({ reading: reading(0.4, 60) }),
    ids.map((id) => ({ id, reason: FULL })),
  );
  expect(count(db, 'load_moments')).toBe(2);
  expect(count(db, 'load_wait_steps')).toBe(6);
});

test('the worst values of a wait are those read while it waited', () => {
  const { ctx, goTo } = journal();
  const first = startLoadWait(ctx, AGENT, FULL, state());
  goTo(5);
  noteLoadWaits(ctx, state({ reading: reading(0.9, 90) }), [{ id: first, reason: FULL }]);
  goTo(10);
  const second = startLoadWait(ctx, OTHER, FULL, state({ reading: reading(0.3, 55) }));
  goTo(15);
  const both = [first, second].map((id) => ({ id, reason: FULL }));
  noteLoadWaits(ctx, state({ reading: reading(0.5, 60) }), both);
  goTo(20);
  endLoadWait(ctx, first, 'started');
  goTo(25);
  noteLoadWaits(ctx, state({ reading: reading(1, 99) }), both);

  const temperatures = listLoadWaits(ctx).map(({ steps }) =>
    steps.map((step) => step.worst!.temperatures.k10),
  );
  expect(temperatures).toEqual([
    [90, 60],
    [60, 99],
  ]);
});

test('points that move add a step, their order alone does not', () => {
  const { ctx, goTo } = journal();
  const pay = { kind: 'agent', id: 7, name: 'pay', points: 4 } as const;
  const suite = { kind: 'command', id: 2, name: 'pnpm test', points: 4 } as const;
  const id = startLoadWait(ctx, AGENT, FULL, state({ holders: [pay, suite] }));
  const note = (over: Partial<LoadState>) =>
    noteLoadWaits(ctx, state(over), [{ id, reason: FULL }]);
  goTo(5);
  note({ holders: [suite, pay] });
  goTo(10);
  note({ holders: [{ ...pay, points: 2 }, suite] });
  goTo(15);
  note({ holders: [{ ...pay, points: 2 }, suite], ceiling: 12 });
  expect(listLoadWaits(ctx)[0]!.steps.map((step) => step.at)).toEqual([at(0), at(10), at(15)]);
});

test('a wait found again goes on; an agent and its command wait apart', () => {
  const { ctx, goTo } = journal();
  const own = startLoadWait(ctx, AGENT, FULL, state());
  const command = startLoadWait(ctx, { ...AGENT, command: 1 }, FULL, state());
  const other = startLoadWait(ctx, { ...AGENT, command: 2 }, FULL, state());
  expect(new Set([own, command, other]).size).toBe(3);
  goTo(5);
  expect(startLoadWait(ctx, AGENT, 'memory is low', state())).toBe(own);
  expect(startLoadWait(ctx, { ...AGENT, command: 1 }, FULL, state())).toBe(command);
  endLoadWait(ctx, own, 'started');
  expect(startLoadWait(ctx, AGENT, FULL, state())).not.toBe(own);
});

test('an ended wait does not change any more', () => {
  const { ctx, goTo } = journal();
  const id = startLoadWait(ctx, AGENT, FULL, state());
  endLoadWait(ctx, id, 'forced');
  const before = listLoadWaits(ctx);
  expect(before[0]!.end).toBeNull();
  goTo(90);
  noteLoadWaits(ctx, state(), [{ id, reason: 'memory is low' }]);
  endLoadWait(ctx, id, 'dropped', state());
  expect(listLoadWaits(ctx)).toEqual(before);
});

test('a rollback leaves the next readings to be kept', () => {
  const { ctx, goTo } = journal();
  const id = startLoadWait(ctx, AGENT, FULL, state());
  goTo(5);
  const low = [{ id, reason: 'memory is low' }];
  expect(() =>
    transaction(ctx, () => {
      noteLoadWaits(ctx, state(), low);
      throw new Error('undone');
    }),
  ).toThrow('undone');
  expect(listLoadWaits(ctx)[0]!.steps).toHaveLength(1);
  noteLoadWaits(ctx, state(), low);
  expect(listLoadWaits(ctx)[0]!.steps.map(({ reason }) => reason)).toEqual([FULL, 'memory is low']);
});

test('waits nobody follows after a restart end as lost, at the last that is known', () => {
  const { ctx, goTo } = journal();
  const lost = startLoadWait(ctx, AGENT, FULL, state());
  const kept = startLoadWait(ctx, OTHER, FULL, state());
  goTo(70);
  noteLoadWaits(ctx, state(), [{ id: lost, reason: FULL }]);
  goTo(5000);
  expect(loseLoadWaits(ctx, [kept])).toBe(1);
  expect(openLoadWaits(ctx).map((wait) => wait.id)).toEqual([kept]);
  expect(listLoadWaits(ctx)[0]).toMatchObject({ id: lost, outcome: 'lost', endedAt: at(70) });
});

test('each change of points or total keeps its cause and what was measured', () => {
  const { ctx, goTo } = journal();
  const up = {
    agent: { id: 3, name: 'cart', session: 's1' },
    from: 2,
    to: 4,
    cause: 'above its points for 30 s',
    usage: { cpu: 5.5, memory: 3 * GIB },
    reading: reading(0.5, 60),
  };
  const down = {
    agent: null,
    from: 10,
    to: 8,
    cause: 'the machine was hot',
    usage: null,
    reading: reading(0.9, 97),
  };
  addPointsChange(ctx, up);
  addPointsChange(ctx, { ...up, from: 4, to: 4 });
  goTo(60);
  addPointsChange(ctx, down);

  expect(listPointsChanges(ctx)).toEqual([
    { id: 1, at: at(0), ...up },
    { id: 2, at: at(60), ...down },
  ]);
  expect(listPointsChanges(ctx, { of: 3 }).map(({ to }) => to)).toEqual([4]);
  expect(listPointsChanges(ctx, { of: 'total' }).map(({ to }) => to)).toEqual([8]);
  expect(listPointsChanges(ctx, { since: at(60) })).toHaveLength(1);
  expect(listPointsChanges(ctx, { until: at(60) })).toHaveLength(1);
});

test('the total is a heated one until it is all back or something else moves it', () => {
  const { ctx } = journal();
  const total = (from: number, to: number, cause: string) =>
    addPointsChange(ctx, { agent: null, from, to, cause, usage: null, reading: null });
  expect(heatedTotal(ctx)).toBeUndefined();
  total(8, 7, 'cpu');
  expect(heatedTotal(ctx)).toBeUndefined();
  total(7, 5, 'heat');
  total(5, 6, 'calm');
  addPointsChange(ctx, {
    agent: { id: 3, name: 'cart', session: 's1' },
    from: 1,
    to: 2,
    cause: 'cpu',
    usage: null,
    reading: null,
  });
  expect(heatedTotal(ctx)).toBe(6);
  total(6, 7, 'calm');
  expect(heatedTotal(ctx)).toBeUndefined();
  total(7, 5, 'heat');
  total(5, 3, 'heat');
  total(3, 5, 'calm');
  expect(heatedTotal(ctx)).toBe(5);
  total(5, 4, 'memory');
  expect(heatedTotal(ctx)).toBeUndefined();
  total(4, 2, 'heat');
  total(2, 10, 'limit');
  expect(heatedTotal(ctx)).toBeUndefined();
});

test('a heavy command keeps its wait, its points, its real use and its exit code', () => {
  const { ctx, goTo } = journal();
  const input = { session: 's1', agent: null, agentName: null, command: 'pnpm test', points: 4 };
  const id = askHeavyCommand(ctx, input);
  goTo(40);
  startHeavyCommand(ctx, id);
  const dropped = askHeavyCommand(ctx, { ...input, command: 'pnpm build' });
  expect(openHeavyCommands(ctx)).toHaveLength(2);
  goTo(100);
  const usage = { averageCpu: 6.2, peakCpu: 14, peakMemory: 9 * GIB };
  endHeavyCommand(ctx, id, { exitCode: 1, usage });
  endHeavyCommand(ctx, dropped, { exitCode: null, usage: null });
  goTo(200);
  endHeavyCommand(ctx, id, { exitCode: 0, usage: null });
  startHeavyCommand(ctx, dropped);

  expect(openHeavyCommands(ctx)).toEqual([]);
  const untold = { folder: null, code: null };
  expect(listHeavyCommands(ctx)).toEqual([
    {
      id,
      ...input,
      ...untold,
      askedAt: at(0),
      startedAt: at(40),
      endedAt: at(100),
      exitCode: 1,
      usage,
    },
    {
      id: dropped,
      ...input,
      ...untold,
      command: 'pnpm build',
      askedAt: at(40),
      startedAt: null,
      endedAt: at(100),
      exitCode: null,
      usage: null,
    },
  ]);
});

test('a period gives what overlaps it', () => {
  const { ctx, goTo } = journal();
  const early = startLoadWait(ctx, AGENT, FULL, state());
  goTo(50);
  endLoadWait(ctx, early, 'started');
  goTo(100);
  const open = startLoadWait(ctx, AGENT, FULL, state());
  const ids = (period: { since?: string; until?: string }) =>
    listLoadWaits(ctx, period).map((wait) => wait.id);
  expect(ids({ since: at(30) })).toEqual([early, open]);
  expect(ids({ since: at(60) })).toEqual([open]);
  expect(ids({ until: at(100) })).toEqual([early]);
});

test('the purge drops what ended more than 30 days ago, and nothing still open', () => {
  const { db, ctx, goTo } = journal();
  const command = { session: 's1', agent: 3, agentName: 'cart', command: 'pnpm test', points: 4 };
  const change = { agent: null, from: 8, to: 6, cause: 'hot', usage: null, reading: null };
  let seconds = 0;
  const fill = () => {
    const wait = startLoadWait(ctx, AGENT, FULL, state());
    goTo(++seconds);
    endLoadWait(ctx, wait, 'started', state({ holders: [] }));
    addPointsChange(ctx, change);
    endHeavyCommand(ctx, askHeavyCommand(ctx, command), { exitCode: 0, usage: null });
    return wait;
  };
  fill();
  const open = startLoadWait(ctx, OTHER, FULL, state());
  const running = askHeavyCommand(ctx, command);
  goTo((seconds = DAY));
  const young = fill();

  goTo(LOAD_JOURNAL_KEEP_DAYS * DAY);
  expect(purgeLoadJournal(ctx)).toBe(0);
  expect(count(db, 'load_moments')).toBe(5);
  goTo(LOAD_JOURNAL_KEEP_DAYS * DAY + 2);
  expect(purgeLoadJournal(ctx)).toBe(3);

  expect(listLoadWaits(ctx).map((wait) => wait.id)).toEqual([open, young]);
  expect(listPointsChanges(ctx)).toHaveLength(1);
  expect(listHeavyCommands(ctx).map(({ id }) => id)).toContain(running);
  expect(listHeavyCommands(ctx)).toHaveLength(2);
  // One of the wait still open, two of the young one.
  expect(count(db, 'load_moments')).toBe(3);
  const steps = db.prepare('SELECT DISTINCT wait FROM load_wait_steps ORDER BY wait').all();
  expect(steps.map((row) => row.wait)).toEqual([open, young]);
});

test('the commands that ended on a code are listed with what ran them', () => {
  const { ctx, goTo } = journal();
  const input = { session: 's1', agent: 3, agentName: 'cart', points: 4, folder: '/shop-api' };
  const [tests, build, running] = ['pnpm test', 'pnpm build', 'pnpm e2e'].map((command) =>
    askHeavyCommand(ctx, { ...input, command }),
  );
  goTo(30);
  endHeavyCommand(ctx, build!, { exitCode: 1, usage: null });
  goTo(60);
  endHeavyCommand(ctx, tests!, { exitCode: 0, usage: null });
  for (const id of [tests!, build!, running!]) setHeavyCommandCode(ctx, id, 'abc');

  expect(listCommandsOnCode(ctx, 'abc')).toMatchObject([
    { command: 'pnpm build', folder: '/shop-api', exitCode: 1, agentName: 'cart', endedAt: at(30) },
    { command: 'pnpm test', exitCode: 0, endedAt: at(60) },
  ]);
  expect(listCommandsOnCode(ctx, 'def')).toEqual([]);
});
