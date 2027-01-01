import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test } from 'vite-plus/test';
import {
  createWorkspace,
  globalConfigPath,
  openCarnetStore,
  pendingItems,
  prepareServerNew,
} from '@rucher/core';
import {
  databasePath,
  type MachineMonitor,
  type MachineReading,
  rucherPaths,
} from '@rucher/system';
import { Pauser } from '../src/pauser.ts';
import { RaiseProposer } from '../src/raise-proposer.ts';
import { Room } from '../src/room.ts';
import { SensorNotes } from '../src/sensor-notes.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const MINUTE = 60;
const DAY = 24 * 60 * MINUTE;
const STEP_MS = 5000;
const GIB = 1024 ** 3;
const HOST = { forkUnavailable: null, closed: false, permissions: [] };

// One agent holds the whole room and another waits, on a machine with plenty left.
function shared(machine: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-raise-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  mkdirSync(join(root, 'repos', 'shop-api'), { recursive: true });
  createWorkspace('shop', { repos: [join(root, 'repos', 'shop-api')], env });
  const path = globalConfigPath(rucherPaths(env).config);
  mkdirSync(dirname(path), { recursive: true });
  const config = (over: Record<string, unknown> = {}) =>
    writeFileSync(path, JSON.stringify({ machine: { points: 4, ...machine, ...over } }));
  config();
  const clock = { now: Date.parse('2026-12-01T10:00:00.000Z') };
  const store = openCarnetStore({
    env,
    now: () => new Date(clock.now),
    machineSize: () => ({ processors: load.processors, memory: 32 * GIB }),
  });
  cleanups.unshift(() => store.close());
  const carnet = store.workspace('shop');
  const session = (name: string) =>
    prepareServerNew(carnet, { kind: 'active', name, harness: 'claude-code', env }).session.id;
  const cart = session('cart');

  const load = {
    cpu: 0.3 as number | undefined,
    available: 60,
    temperature: 50,
    near: 0,
    processors: 16,
  };
  const monitor: MachineMonitor = {
    start: () => undefined,
    stop: () => undefined,
    sample: () => Promise.resolve(),
    reading: (): MachineReading => ({
      at: clock.now,
      ...(load.cpu === undefined ? {} : { cpu: load.cpu }),
      processors: load.processors,
      memory: { total: 32 * GIB, available: (load.available / 100) * 32 * GIB },
      // Its first limit is 92 °C.
      sensors: [{ id: 'z', name: 'board', temperature: load.temperature, critical: 100 }],
    }),
    heldFor: () => 0,
    aboveFor: (_, level) => (load.temperature >= level ? load.near * 1000 : 0),
    track: () => undefined,
    trackCommand: () => undefined,
    usage: () => [{ owner: { session: cart, agent: 1 }, cpu: 4, memory: 1, processes: [] }],
    useOf: () => undefined,
    commands: () => [],
    onReading: () => () => undefined,
  };
  const log = (line: string) => void (line.includes('not ') && expect.fail(line));
  const room = new Room({ env, machine: monitor, now: () => clock.now, calmMs: 0, log });
  // Agents at work, of 4 points each.
  const occupy = (agents: number) => {
    room.running = () =>
      Array.from({ length: agents }, (_, at) => ({
        id: 100 + at,
        session: cart,
        name: `agent-${at}`,
        level: 3,
      }));
  };
  occupy(1);
  const waits = (id: number, of = cart) =>
    room.request({
      key: String(id),
      owner: { session: of, agent: id },
      level: () => 3,
      since: clock.now,
      boot: false,
      start: () => Promise.resolve(),
      held: () => undefined,
    });
  const server = () =>
    new RaiseProposer({
      env,
      machine: monitor,
      room,
      carnet: () => store.workspace(null),
      now: () => clock.now,
      log,
    });
  let proposer = server();
  // What was not written yet is lost, and nothing is seen meanwhile.
  const restart = (whileStopped: () => void = () => undefined) => {
    whileStopped();
    proposer = server();
  };
  const limits = () => {
    const db = new DatabaseSync(databasePath(env), { readOnly: true });
    const rows = db.prepare('SELECT points FROM machine_limits ORDER BY id').all();
    db.close();
    return rows.map((row) => row.points);
  };
  // In seconds, what is stored from then on, and the time it was stored over.
  const storedSince = (from: number) => {
    const db = new DatabaseSync(databasePath(env), { readOnly: true });
    const row = db
      .prepare('SELECT SUM(waited) AS waited, MAX(at) AS last FROM load_spare_waits WHERE at >= ?')
      .get(new Date(from).toISOString()) as { waited: number; last: string };
    db.close();
    return { waited: row.waited / 1000, over: (Date.parse(row.last) - from) / 1000 };
  };
  const pass = (seconds: number) => {
    for (let at = 0; at < seconds * 1000; at += STEP_MS) {
      clock.now += STEP_MS;
      room.pump();
      room.read();
      proposer.read();
    }
  };
  const asked = (of = cart) =>
    pendingItems(carnet, of, []).find(({ id }) => id.startsWith('raise:'));
  const answer = (option: string) =>
    carnet.supervisor.reply(cart, { item: asked()!.id, option }, HOST);
  // In seconds.
  const waited = (points = 4) =>
    (carnet.loadJournal.spareWaits('2026-01-01', points)?.waited ?? 0) / 1000;
  return {
    env,
    path,
    read: () => readFileSync(path, 'utf8'),
    config,
    clock,
    carnet,
    session,
    cart,
    load,
    monitor,
    room,
    waits,
    occupy,
    strained: () => proposer.strained(),
    restart,
    limits,
    storedSince,
    pass,
    asked,
    answer,
    waited,
  };
}

test('over an hour of waits with the machine far from its limits: asked with figures, not written', () => {
  const s = shared();
  const before = s.read();
  s.waits(2);
  // The first 10 minutes count for nothing: what came before is not known.
  s.pass(68 * MINUTE);
  expect(s.asked()).toBeUndefined();
  s.load.cpu = 0.48;
  s.load.available = 41;
  s.pass(8 * MINUTE);
  const item = s.asked()!;
  expect(item).toMatchObject({
    title: 'Raise the maximum room from 50% to 75%?',
    author: 'server',
  });
  expect(item.text).toContain('waited 1.0 h in all for a maximum room of 50% of the machine');
  expect(item.text).toContain('processors at 48 % at most, 41 % of the memory available at least');
  expect(item.expected?.who).toBe('human');
  expect(item.options.map(({ id, label }) => [id, label])).toEqual([
    ['raise:accept', 'Raise to 75%'],
    ['raise:refuse', 'Keep 50%'],
  ]);
  s.pass(60 * MINUTE);
  expect(s.asked()!.id).toBe(item.id);
  expect(s.read()).toBe(before);
});

test('accepted, it writes the global config, and the next one needs another hour', () => {
  const s = shared();
  s.waits(2);
  s.pass(80 * MINUTE);
  s.answer('raise:accept');
  expect(JSON.parse(s.read())).toEqual({ machine: { points: '75%' } });
  expect(s.asked()).toBeUndefined();
  expect(s.room.contents()).toMatchObject({ total: 6, limit: 6 });
  countsAnew(s);
});

test('a raise undone by hand is not asked again without another hour of waits', () => {
  const s = shared();
  s.waits(2);
  s.pass(80 * MINUTE);
  s.answer('raise:accept');
  s.pass(30 * MINUTE);
  s.config({ points: 4 });
  s.pass(50 * MINUTE);
  expect(s.asked()).toBeUndefined();
  s.pass(20 * MINUTE);
  expect(s.asked()).toMatchObject({ title: 'Raise the maximum room from 50% to 75%?' });
});

test('refused, it writes nothing and stays away 7 days', () => {
  const s = shared();
  const before = s.read();
  s.waits(2);
  s.pass(80 * MINUTE);
  s.answer('raise:refuse');
  s.pass(3 * 60 * MINUTE);
  s.clock.now += (6 * DAY + 20 * 60 * MINUTE) * 1000;
  s.pass(30 * MINUTE);
  expect(s.asked()).toBeUndefined();
  expect(s.read()).toBe(before);
  s.pass(3 * 60 * MINUTE);
  expect(s.asked()).toBeDefined();
});

test('waits older than 7 days are not counted', () => {
  const s = shared();
  s.waits(2);
  s.pass(55 * MINUTE);
  s.clock.now += 8 * DAY * 1000;
  s.pass(30 * MINUTE);
  expect(s.waited()).toBeGreaterThan(60 * MINUTE);
  expect(s.asked()).toBeUndefined();
});

test('a wait near a limit is not counted, a short peak of a sensor is', () => {
  const s = shared();
  s.waits(2);
  s.pass(20 * MINUTE);
  const during = (over: Partial<typeof s.load>) => {
    const calm = { ...s.load };
    s.pass(4 * MINUTE);
    const from = s.waited();
    Object.assign(s.load, over);
    s.pass(10 * MINUTE);
    Object.assign(s.load, calm);
    s.pass(4 * MINUTE);
    // Without the calm minutes on both sides.
    return s.waited() - from;
  };
  const calm = during({});
  expect(calm).toBe(14 * MINUTE);
  expect(during({ cpu: 0.6 })).toBe(calm - 10 * MINUTE);
  expect(during({ cpu: undefined })).toBe(calm - 10 * MINUTE);
  expect(during({ available: 30 })).toBe(calm - 10 * MINUTE);
  // Within 10 °C of 92 °C, for less than a minute at each reading, then for longer.
  expect(during({ temperature: 91, near: 55 })).toBe(calm);
  expect(during({ temperature: 82, near: 60 })).toBe(calm);
  expect(during({ temperature: 83, near: 60 })).toBeLessThanOrEqual(calm - 10 * MINUTE);
});

test('a sensor that stays near its limit takes back the time it has been there', () => {
  const s = shared();
  s.waits(2);
  s.pass(20 * MINUTE);
  const kept = shared();
  kept.waits(2);
  kept.pass(20 * MINUTE);
  s.load.temperature = 90;
  s.load.near = 60;
  s.pass(5);
  s.load.temperature = 50;
  s.pass(5 * MINUTE);
  kept.pass(5 * MINUTE + 5);
  expect(kept.waited() - s.waited()).toBe(60);
});

test('nothing counts from 10 minutes after a pause or a freeze to 2 minutes before one', () => {
  const s = shared();
  s.waits(2);
  s.pass(20 * MINUTE);
  s.strained();
  s.pass(5 * MINUTE);
  // 10 minutes counted before it, without the last 2.
  expect(s.waited()).toBeGreaterThan(7.5 * MINUTE);
  expect(s.waited()).toBeLessThanOrEqual(8 * MINUTE);
  const before = s.waited();
  s.pass(5 * MINUTE);
  expect(s.waited()).toBe(before);
  s.pass(10 * MINUTE);
  expect(s.waited()).toBeGreaterThan(before);
});

test('a wait under a lowered total is not counted', () => {
  const s = shared();
  s.waits(2);
  s.load.temperature = 95;
  s.load.near = 60;
  s.pass(5);
  s.load.temperature = 50;
  expect(s.room.contents()).toMatchObject({ total: 2, lowered: { heat: true } });
  expect(s.room.shortOfPoints()).toEqual([]);
  s.pass(7 * MINUTE);
  expect(s.room.contents().total).toBe(4);
  expect(s.room.shortOfPoints()).toHaveLength(1);
});

test('it is asked in every session that waited, and goes when the limit is changed by hand', () => {
  const s = shared();
  const ship = s.session('ship');
  const idle = s.session('idle');
  s.waits(2);
  s.pass(80 * MINUTE);
  expect(s.asked(ship)).toBeUndefined();
  s.waits(3, ship);
  s.pass(5 * MINUTE);
  expect(s.asked(ship)!.id).toBe(s.asked()!.id);
  expect(s.asked(idle)).toBeUndefined();
  s.config({ points: 5 });
  expect(() => s.answer('raise:accept')).toThrow('now 63% of the machine, not 50%');
  expect(JSON.parse(s.read())).toEqual({ machine: { points: 5 } });
  s.pass(MINUTE);
  expect(s.asked()).toBeUndefined();
});

test('the pauser tells each pause', async () => {
  const s = shared({ close: { seconds: 0 } });
  const strained: string[] = [];
  const paused: number[] = [];
  const pauser = new Pauser({
    env: s.env,
    machine: s.monitor,
    room: s.room,
    notes: new SensorNotes({ env: s.env, boot: { boot: 0 }, log: () => undefined }),
    agents: {
      inTurn: () => true,
      runStart: () => 0,
      handedIn: () => false,
      waiting: () => [],
      pause: (agent) => {
        paused.push(agent);
        return Promise.resolve();
      },
    },
    stuck: () => false,
    changed: () => undefined,
    strained: () => strained.push('told'),
    log: () => undefined,
  });
  pauser.read();
  expect(strained).toEqual([]);
  s.load.temperature = 93;
  s.load.near = 60;
  pauser.read();
  await new Promise((resolve) => setImmediate(resolve));
  expect(paused).toEqual([1]);
  expect(strained.length).toBeGreaterThan(0);
  pauser.stop();
});

test('an offer over 100 % says so, and is written as its share', () => {
  const s = shared({ points: '100%' });
  s.load.processors = 8;
  s.config({ points: 4 });
  s.waits(2);
  s.pass(80 * MINUTE);
  const item = s.asked()!;
  expect(item.title).toBe(
    'Raise the maximum room from 100% to 125%, over the real capacity of the machine?',
  );
  expect(item.text).toContain('agents may reserve more than it has');
  s.answer('raise:accept');
  expect(JSON.parse(s.read())).toEqual({ machine: { points: '125%' } });
  expect(s.room.contents()).toMatchObject({ limit: 5 });
  s.pass(3 * 60 * MINUTE);
  expect(s.asked()).toBeUndefined();
});

test('no offer on a machine of 2 points', () => {
  const s = shared({ points: 2 });
  s.load.processors = 4;
  s.waits(2);
  s.pass(80 * MINUTE);
  expect(s.waited(2)).toBeGreaterThan(60 * MINUTE);
  expect(s.asked()).toBeUndefined();
});

test('an open offer over 125 % is dropped', () => {
  const s = shared({ points: 10 });
  s.carnet.raiseProposals.add({
    from: 10,
    to: 12,
    waited: 2 * 60 * MINUTE * 1000,
    cpu: 0.3,
    memory: 0.6,
    sessions: [s.cart],
  });
  expect(s.asked()).toBeUndefined();
  s.pass(MINUTE + 5);
  expect(s.carnet.raiseProposals.last()).toBeUndefined();
});

// An offer needs an hour of new waiting: none after 50 minutes of it, one after 20 more.
function countsAnew(s: ReturnType<typeof shared>) {
  s.pass(50 * MINUTE);
  expect(s.asked()).toBeUndefined();
  s.pass(20 * MINUTE);
  expect(s.asked()).toBeDefined();
}

test('a limit changed by hand and put back counts only what is waited since', () => {
  const s = shared();
  s.waits(2);
  s.pass(60 * MINUTE);
  s.config({ points: 5 });
  s.pass(MINUTE);
  s.config({ points: 4 });
  const stored = s.waited();
  countsAnew(s);
  expect(s.limits()).toEqual([4, 5, 4]);
  expect(s.waited()).toBeGreaterThan(stored + 60 * MINUTE);
});

test('waits not written when the limit changes are not added to those that come after', () => {
  const s = shared();
  s.waits(2);
  // Between two writes, so that one of them holds waits from both sides of the change.
  s.pass(30 * MINUTE + 30);
  s.config({ points: 5 });
  s.pass(5);
  s.config({ points: 4 });
  s.pass(5);
  const back = s.clock.now;
  s.pass(20 * MINUTE);
  const { waited, over } = s.storedSince(back);
  expect(waited).toBeGreaterThan(10 * MINUTE);
  expect(waited).toBeLessThanOrEqual(over);
});

test('an open offer goes as soon as the limit changes, even put back at once', () => {
  const s = shared();
  s.waits(2);
  s.pass(80 * MINUTE);
  expect(s.asked()).toBeDefined();
  s.config({ points: 5 });
  s.pass(5);
  s.config({ points: 4 });
  s.pass(5);
  expect(s.asked()).toBeUndefined();
});

test('the same limit written another way is no change', () => {
  const s = shared();
  s.waits(2);
  s.pass(50 * MINUTE);
  s.config({ points: '50%' });
  s.pass(30 * MINUTE);
  expect(s.limits()).toEqual([4]);
  expect(s.asked()).toBeDefined();
});

test('changes made while the server was stopped are seen at its first reading', () => {
  const s = shared();
  s.waits(2);
  s.pass(60 * MINUTE);
  s.restart(() => s.config({ points: 5 }));
  s.pass(MINUTE);
  s.restart(() => s.config({ points: 4 }));
  // A new server counts nothing for its first 10 minutes.
  s.pass(10 * MINUTE);
  countsAnew(s);
  expect(s.limits()).toEqual([4, 5, 4]);
});

test('after a restart with no change the count goes on', () => {
  const s = shared();
  s.waits(2);
  s.pass(50 * MINUTE);
  s.restart();
  s.pass(40 * MINUTE);
  expect(s.asked()).toBeDefined();
  expect(s.limits()).toEqual([4]);
});

test('the setting removed changes the limit', () => {
  const s = shared();
  s.waits(2);
  s.pass(60 * MINUTE);
  s.config({ points: undefined });
  s.occupy(2);
  countsAnew(s);
  expect(s.limits()).toEqual([4, 8]);
  expect(s.waited()).toBeGreaterThan(45 * MINUTE);
});

test('other hardware changes a limit left to the machine', () => {
  const s = shared({ points: undefined });
  s.occupy(2);
  s.waits(3);
  s.pass(60 * MINUTE);
  s.load.processors = 12;
  s.occupy(1);
  countsAnew(s);
  expect(s.limits()).toEqual([8, 6]);
});

test('other hardware under a number set by hand changes nothing', () => {
  const s = shared();
  s.waits(2);
  s.pass(50 * MINUTE);
  s.load.processors = 12;
  s.pass(30 * MINUTE);
  expect(s.limits()).toEqual([4]);
  expect(s.asked()).toBeDefined();
});

test('a config broken since the start: nothing is stored, counted or offered', () => {
  const s = shared();
  writeFileSync(s.path, '{');
  // No kept copy of the config to load.
  rmSync(join(rucherPaths(s.env).state, 'config'), { recursive: true, force: true });
  s.occupy(2);
  s.waits(2);
  s.pass(80 * MINUTE);
  expect(s.limits()).toEqual([]);
  expect(s.waited(8)).toBe(0);
  expect(s.asked()).toBeUndefined();
  s.config({ points: undefined });
  countsAnew(s);
  expect(s.limits()).toEqual([8]);
});

test('nothing is stored before the machine is read', () => {
  const s = shared();
  const read = s.monitor.reading.bind(s.monitor);
  s.monitor.reading = () => undefined;
  s.pass(MINUTE);
  expect(s.limits()).toEqual([]);
  s.monitor.reading = read;
  s.pass(5);
  expect(s.limits()).toEqual([4]);
});

test('a refusal holds for 7 days even when the limit changes meanwhile', () => {
  const s = shared();
  s.waits(2);
  s.pass(80 * MINUTE);
  s.answer('raise:refuse');
  s.config({ points: 5 });
  s.pass(MINUTE);
  s.config({ points: 4 });
  s.clock.now += (6 * DAY + 20 * 60 * MINUTE) * 1000;
  s.pass(90 * MINUTE);
  expect(s.asked()).toBeUndefined();
  s.pass(3 * 60 * MINUTE);
  expect(s.asked()).toBeDefined();
});
