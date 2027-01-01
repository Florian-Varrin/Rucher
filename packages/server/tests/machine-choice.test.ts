import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { type Decider, globalConfigPath, pointsDecider } from '@rucher/core';
import { type MachineMonitor, type OwnerUsage, rucherPaths } from '@rucher/system';
import { Chooser, type Lead } from '../src/chooser.ts';
import { Leaders } from '../src/leaders.ts';
import { Pauser } from '../src/pauser.ts';
import { Room } from '../src/room.ts';
import { SensorNotes } from '../src/sensor-notes.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function home() {
  const root = mkdtempSync(join(tmpdir(), 'rucher-choice-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = { RUCHER_HOME: root, HOME: root };
  const config = globalConfigPath(rucherPaths(env).config);
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, JSON.stringify({ machine: { points: 4, close: { seconds: 0 } } }));
  return env;
}

// Invented readings: one sensor, critical at 90 °C.
function fakeMachine() {
  const state = { temperature: 40, lasted: 0 };
  let usage: OwnerUsage[] = [];
  const monitor: MachineMonitor = {
    start: () => undefined,
    stop: () => undefined,
    sample: () => Promise.resolve(),
    reading: () => ({
      at: Date.now(),
      processors: 8,
      memory: { total: 100, available: 50 },
      sensors: [{ id: 'z', name: 'board', temperature: state.temperature, critical: 90 }],
    }),
    heldFor: () => 0,
    aboveFor: () => state.lasted,
    track: () => undefined,
    usage: () => usage,
    trackCommand: () => {},
    useOf: () => undefined,
    commands: () => [],
    onReading: () => () => undefined,
  };
  const at = (temperature: number) => {
    state.temperature = temperature;
    state.lasted = temperature > 40 ? 120_000 : 0;
  };
  return {
    monitor,
    cool: () => at(40),
    close: () => at(83),
    hot: () => at(88),
    busy(agents: Record<number, number>) {
      usage = Object.entries(agents).map(([agent, cpu]) => ({
        owner: { session: 's', agent: Number(agent) },
        cpu,
        memory: 1024 ** 2,
        processes: [],
      }));
    },
  };
}

type Machine = ReturnType<typeof fakeMachine>;

// Agents under 10 belong to the job of orchestrator 100, those from 10 to 19 to that of 200.
const leadOf = (agent: number): Lead | undefined => {
  if (agent >= 20) return undefined;
  const id = agent < 10 ? 100 : 200;
  return { id, name: `lead-${id}`, job: id / 100 };
};

class TestChooser extends Chooser {
  override leadOf(agent: number) {
    return leadOf(agent);
  }
  override nameOf(agent: number) {
    return `a${agent}`;
  }
}

function chooser() {
  const asked: { lead: number; text: string }[] = [];
  const subject = new TestChooser({
    store: () => {
      throw new Error('no store');
    },
    send: (lead, text) => asked.push({ lead, text }) > 0,
    log: () => undefined,
  });
  cleanups.push(() => subject.stop());
  return { subject, asked };
}

function room({ decider, machine = fakeMachine() }: { decider?: Decider; machine?: Machine } = {}) {
  const env = home();
  vi.useFakeTimers();
  const { subject, asked } = chooser();
  const queue = new Room({
    env,
    machine: machine.monitor,
    chooser: subject,
    log: () => undefined,
    calmMs: 0,
    ...(decider ? { decider } : {}),
  });
  const running = new Map<string, 1 | 2 | 3>();
  queue.running = () =>
    [...running].map(([name, level]) => ({
      id: Number(name.slice(1)) || name.charCodeAt(0),
      session: 's',
      name,
      level,
    }));
  const started: string[] = [];
  const request = (
    agent: number,
    level: 1 | 2 | 3,
    since = agent,
    kept: { paused?: boolean; boot?: boolean } = {},
  ) =>
    queue.request(
      {
        key: String(agent),
        owner: { session: 's', agent },
        level: () => level,
        since,
        boot: false,
        ...kept,
        start: () => {
          started.push(`a${agent}`);
          running.set(`a${agent}`, level);
          return Promise.resolve();
        },
        held: () => undefined,
      },
      { later: true },
    );
  const turn = async () => {
    queue.pump();
    await vi.advanceTimersByTimeAsync(1);
  };
  const end = async (name: string) => {
    running.delete(name);
    await turn();
  };
  return { queue, chooser: subject, asked, started, running, request, turn, end, machine };
}

// Two agents of 2 points run, three more of 2 points wait.
async function full() {
  const r = room();
  r.running.set('x', 2).set('y', 2);
  r.request(1, 2);
  r.request(2, 2);
  r.request(3, 2);
  await r.turn();
  return r;
}

test('room that frees up asks once, and a stable state asks nothing', async () => {
  const r = await full();
  expect(r.asked).toEqual([]);
  await r.end('x');
  expect(r.asked.map(({ lead }) => lead)).toEqual([100]);
  expect(r.asked[0]!.text).toContain('- a3: 100% of the machine, waiting');
  expect(r.started).toEqual([]);
  await r.turn();
  await r.turn();
  expect(r.asked).toHaveLength(1);
  r.chooser.pick(100, ['a3']);
  await vi.advanceTimersByTimeAsync(1);
  expect(r.started).toEqual(['a3']);
  await r.turn();
  expect(r.asked).toHaveLength(1);
  await r.end('a3');
  expect(r.asked).toHaveLength(2);
});

test('what was not picked waits until more room is free', async () => {
  const r = room();
  r.running.set('x', 2).set('y', 2);
  r.request(1, 2);
  r.request(2, 2);
  r.request(3, 2);
  await r.turn();
  r.running.clear();
  await r.turn();
  r.chooser.pick(100, ['a2']);
  await vi.advanceTimersByTimeAsync(1);
  await r.turn();
  // 2 points stay free, for which the two others wait.
  expect(r.started).toEqual(['a2']);
  expect(r.asked).toHaveLength(1);
  // More is free, and both fit: nothing is left to choose.
  await r.end('a2');
  expect(r.started).toEqual(['a2', 'a1', 'a3']);
  expect(r.asked).toHaveLength(1);
});

test('without an answer within a minute the oldest start', async () => {
  const r = await full();
  await r.end('x');
  await vi.advanceTimersByTimeAsync(59_000);
  expect(r.started).toEqual([]);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(r.started).toEqual(['a1']);
  expect(() => r.chooser.pick(100, ['a2'])).toThrow('No question is open');
});

test('a choice above the room, or outside the choices, is refused', async () => {
  const r = await full();
  await r.end('x');
  expect(() => r.chooser.pick(100, ['a2', 'a3'])).toThrow('200% of the machine and 100% is free');
  expect(() => r.chooser.pick(100, ['other'])).toThrow('Pick among a1, a2, a3');
  expect(() => r.chooser.pick(100, [])).toThrow('Pick among');
  expect(r.started).toEqual([]);
  r.chooser.pick(100, ['a2']);
  await vi.advanceTimersByTimeAsync(1);
  expect(r.started).toEqual(['a2']);
});

test('one orchestrator never moves the agents of another job', async () => {
  const r = room();
  r.running.set('x', 2).set('y', 2);
  r.request(1, 2, 1);
  r.request(11, 2, 2);
  r.request(2, 2, 3);
  await r.turn();
  r.running.clear();
  await r.turn();
  expect(r.asked.map(({ lead }) => lead)).toEqual([100]);
  expect(r.asked[0]!.text).not.toContain('a11');
  // The other job's one does not wait for the answer.
  expect(r.started).toEqual(['a11']);
  r.chooser.pick(100, ['a2']);
  await vi.advanceTimersByTimeAsync(1);
  expect(r.started).toEqual(['a11', 'a2']);
});

test('a limit that gets close drops the question', async () => {
  const r = await full();
  await r.end('x');
  r.machine.close();
  await r.turn();
  expect(() => r.chooser.pick(100, ['a2'])).toThrow('No question is open');
  expect(r.started).toEqual([]);
});

function pauser(machine = fakeMachine()) {
  vi.useFakeTimers();
  const env = home();
  const { subject, asked } = chooser();
  const paused: number[] = [];
  const quiet = () => undefined;
  const guard = new Pauser({
    env,
    machine: machine.monitor,
    chooser: subject,
    room: new Room({ env, machine: machine.monitor, log: quiet }),
    notes: new SensorNotes({ env, boot: { boot: 0, bootId: 'b' }, log: quiet }),
    agents: {
      inTurn: () => true,
      runStart: (agent) => agent,
      handedIn: () => false,
      waiting: () => [],
      pause: (agent) => {
        paused.push(agent);
        machine.busy({ 1: 1, 2: 2, 11: 0.5 });
        return Promise.resolve();
      },
    },
    stuck: () => false,
    changed: quiet,
    log: quiet,
  });
  cleanups.push(() => guard.stop());
  return { guard, chooser: subject, asked, paused, machine };
}

test('a limit that gets close asks once, for the order of the pauses', async () => {
  const p = pauser();
  p.machine.busy({ 1: 1, 2: 2, 11: 0.5 });
  p.machine.close();
  p.guard.read();
  p.guard.read();
  expect(p.asked.map(({ lead }) => lead)).toEqual([100]);
  expect(p.asked[0]!.text).not.toContain('a11');
  expect(p.paused).toEqual([]);
  p.chooser.pick(100, ['a1', 'a2']);
  await vi.advanceTimersByTimeAsync(1);
  expect(p.paused).toEqual([1]);
  p.guard.read();
  expect(p.asked).toHaveLength(1);
});

test('without an answer the costliest is paused', async () => {
  const p = pauser();
  p.machine.busy({ 1: 1, 2: 2 });
  p.machine.close();
  p.guard.read();
  await vi.advanceTimersByTimeAsync(61_000);
  expect(p.paused).toEqual([2]);
});

test('the brake never asks, and ends a question under way', async () => {
  const p = pauser();
  p.machine.busy({ 1: 1, 2: 2 });
  p.machine.hot();
  p.guard.read();
  expect(p.asked).toEqual([]);
  p.machine.cool();
  p.guard.read();

  const q = pauser();
  q.machine.busy({ 1: 1, 2: 2 });
  q.machine.close();
  q.guard.read();
  q.machine.hot();
  q.guard.read();
  expect(() => q.chooser.pick(100, ['a1'])).toThrow('No question is open');
  expect(q.asked).toHaveLength(1);
});

test('a question about pauses is not dropped with the one about starts', async () => {
  const p = pauser();
  const settled: unknown[] = [];
  p.chooser.ask(
    { id: 100, name: 'lead-100', job: 1 },
    { kind: 'start', state: '', choices: [], settle: (picked) => settled.push(picked) },
  );
  p.machine.busy({ 1: 1, 2: 2 });
  p.machine.close();
  p.guard.read();
  // The newer question leaves the older one to the plain rule.
  expect(settled).toEqual([undefined]);
  p.chooser.cancel(100, 'start');
  p.chooser.pick(100, ['a1']);
  await vi.advanceTimersByTimeAsync(1);
  expect(p.paused).toEqual([1]);
});

const minutes = async (turn: () => Promise<void>, count: number) => {
  for (let i = 0; i < count; i++) {
    await vi.advanceTimersByTimeAsync(60_000);
    await turn();
  }
};

// a1, a2 and a3 wait, the orchestrator is asked who takes the 4 points.
async function empty(options: Parameters<typeof room>[0] = {}) {
  const r = room(options);
  r.running.set('x', 2).set('y', 2);
  r.request(1, 2);
  r.request(2, 2);
  r.request(3, 2);
  await r.turn();
  r.running.clear();
  await r.turn();
  return r;
}

test('an agent that left the queue cannot be picked, and holds nobody', async () => {
  const r = await empty();
  r.queue.drop('1');
  expect(() => r.chooser.pick(100, ['a1'])).toThrow('a1 no longer waits');
  await minutes(r.turn, 2);
  expect(r.started).toEqual(['a2', 'a3']);
});

test('a pick closed while it waits for a boot slot frees the others', async () => {
  const r = room();
  r.running.set('x', 2).set('y', 2);
  for (const agent of [1, 2, 3]) r.request(agent, 2, agent, { boot: true });
  await r.turn();
  r.running.delete('x');
  await r.turn();
  const boots = r.queue as unknown as { booting: number };
  boots.booting = 2;
  r.chooser.pick(100, ['a1']);
  await vi.advanceTimersByTimeAsync(1);
  await r.turn();
  expect(r.started).toEqual([]);
  r.queue.drop('1');
  boots.booting = 0;
  await r.turn();
  expect(r.asked).toHaveLength(2);
});

test('an orchestrator that no longer leads holds nobody', async () => {
  const r = await empty();
  r.chooser.pick(100, ['a1']);
  await vi.advanceTimersByTimeAsync(1);
  await r.turn();
  // 2 points stay free and a1 runs: only the orchestrator's choice holds a2.
  expect(r.started).toEqual(['a1']);
  r.chooser.leadOf = () => undefined;
  await r.turn();
  expect(r.started).toEqual(['a1', 'a2']);
});

test('room freed while the question was open is new room for those not picked', async () => {
  const r = await full();
  await r.end('x');
  await r.end('y');
  r.chooser.pick(100, ['a1']);
  await vi.advanceTimersByTimeAsync(1);
  await r.turn();
  expect(r.started).toEqual(['a1']);
  // a2 and a3 have 2 points for one of them.
  expect(r.asked).toHaveLength(2);
});

test('once the paused ones have gone on, room that frees up is asked about', async () => {
  const r = room();
  r.request(1, 2, 1, { paused: true });
  r.request(2, 2, 2, { paused: true });
  r.request(3, 2);
  r.request(4, 2);
  r.request(5, 2);
  await r.turn();
  r.chooser.pick(100, ['a2', 'a1']);
  await vi.advanceTimersByTimeAsync(10);
  await r.turn();
  await r.turn();
  expect(r.started).toEqual(['a2', 'a1']);
  await r.end('a2');
  expect(r.asked).toHaveLength(2);
});

test('no choice holds anyone while no agent runs', async () => {
  // Never starts a1, so the choice of it stays one that could still lead to a start.
  const decider: Decider = (state) => {
    const choices = pointsDecider(state);
    return { ...choices, start: choices.start.filter((key) => key !== '1') };
  };
  const r = await empty({ decider });
  r.chooser.pick(100, ['a1']);
  await vi.advanceTimersByTimeAsync(1);
  await r.turn();
  expect(r.started).toEqual(['a2']);
  expect(r.asked).toHaveLength(1);
});

test('a brake during the question does not make the episode be asked about again', async () => {
  const p = pauser();
  p.machine.busy({ 1: 1, 2: 2 });
  for (let i = 0; i < 3; i++) {
    p.machine.close();
    p.guard.read();
    p.machine.hot();
    p.guard.read();
  }
  expect(p.asked).toHaveLength(1);
});

test('a turn that only answered a question deals with no line', async () => {
  const lead = { id: 100, name: 'lead-100', job: 1, session: 's', role: 'orchestrator' };
  const agent = { ...lead, harnessRef: 'r', status: 'running', stopped: undefined };
  let read = 0;
  const carnet = {
    revision: () => '1',
    agents: { byId: () => agent, list: () => [agent] },
    jobs: { require: () => ({ owner: 'orchestrator' }) },
    mainContext: {
      pending: () => [],
      list: () => {
        read += 1;
        return [];
      },
    },
  };
  let onRead: (() => void) | undefined;
  const leaders = new Leaders({
    store: { workspace: () => carnet, forSession: () => carnet } as never,
    agents: {
      hasProcess: () => true,
      send: (_id: number, _input: unknown, options: { onRead: () => void }) => {
        onRead = options.onRead;
        return Promise.resolve();
      },
    } as never,
    wakes: {} as never,
    isOpen: () => true,
    resuming: () => false,
    blocked: () => false,
    changed: () => undefined,
    log: () => undefined,
  });
  expect(leaders.ask(100, 'who?')).toBe(true);
  onRead!();
  leaders.turnEnded(carnet as never, agent as never);
  expect(read).toBe(0);
  leaders.turnEnded(carnet as never, agent as never);
  expect(read).toBe(1);
});
