import { expect, test } from 'vite-plus/test';
import {
  enrichStatusView,
  limitPassed,
  limitReading,
  passedLimit,
  pausedCause,
  renderAgentListLine,
  renderSections,
  roomView,
  START_QUESTION,
  TOOLS,
} from '../src/index.ts';
import type { AgentRuntime } from '../src/index.ts';
import { startLeader } from '../src/orchestrator.ts';
import { SESSION, withSession } from './helpers.ts';
import { globalConfigPath, machineSettings } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MachineMonitor, MachineReading } from '@rucher/system';
import { settingsList, settingsSet } from '../src/index.ts';
import { testHome } from './helpers.ts';

function setup() {
  const { carnet } = withSession();
  const agent = carnet.agents.start(SESSION, { name: 'cart', task: 't', kind: 'research' });
  const session = () => carnet.status.view({ session: SESSION }).sessions[0]!;
  const listed = () => renderAgentListLine(session().agents[0]!);
  const pane = () => renderSections(session());
  const served = (reason?: string) =>
    enrichStatusView(
      carnet.status.view({ session: SESSION }),
      { compact: false },
      undefined,
      undefined,
      undefined,
      undefined,
      () => reason,
    ).sessions[0]!.agents[0]!;
  return { carnet, agent, listed, pane, served };
}

test('an agent that waits for room says its load in a word, in the list, the pane and the view', () => {
  const { carnet, agent, listed, pane, served } = setup();
  carnet.agents.waitForRoom(agent.id);
  carnet.agents.moveStatus(agent.id, 'running', 'waiting for room: the room is full');
  const hold = 'waiting for room';
  expect(served().level).toBeLessThan(3);

  expect(listed()).toContain(`[running] [${hold}] — the room is full`);
  expect(pane()).toContain(`${hold} — the room is full`);
  expect(served().doing).toBe(hold);
  expect(served().forceStart).toBeUndefined();
  expect(served('the room is full').forceStart!.question).toBe(START_QUESTION);
  expect(listed()).not.toMatch(/points?\b|level/);
});

test('a paused agent says why once, and may be started by hand outside an emergency', () => {
  const { carnet, agent, listed, pane, served } = setup();
  const cause = 'board 88 °C for 25 s';
  carnet.agents.markStopped(agent.id, { kind: 'paused', cause });
  carnet.agents.waitForRoom(agent.id);
  carnet.agents.moveStatus(agent.id, 'running', `paused: ${cause}`);

  expect(listed()).toContain(`[paused: ${cause}]`);
  expect(listed()).not.toContain('—');
  expect(pane().split(cause)).toHaveLength(2);
  expect(served('the room is full')).toMatchObject({ doing: 'paused' });
  expect(served('').forceStart!.question).toContain(`paused to protect this computer: ${cause}.`);
  expect(served().forceStart!.question).toBe(
    `Start it without waiting? It was paused to protect this computer: ${cause}. The machine may slow down or get hot.`,
  );
});

test('a heavy agent that waits for room says so', () => {
  const { carnet } = setup();
  const heavy = carnet.agents.start(SESSION, {
    name: 'big',
    task: 't',
    kind: 'research',
    level: 3,
  });
  carnet.agents.waitForRoom(heavy.id);
  carnet.agents.moveStatus(heavy.id, 'running', 'waiting for room: the room is full');
  const row = carnet.status
    .view({ session: SESSION })
    .sessions[0]!.agents.find(({ id }) => id === heavy.id)!;
  expect(renderAgentListLine(row)).toContain('[waiting for room (heavy)]');
});

test('an agent that runs says nothing of the machine', () => {
  const { listed, served } = setup();
  expect(listed()).not.toContain('[paused');
  expect(listed()).not.toContain('waiting for room');
  expect(served('the room is full').forceStart).toBeUndefined();
});

function monitor(reading: Partial<MachineReading>, lasted: number): MachineMonitor {
  const full = {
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
    heldFor: () => lasted,
    aboveFor: () => lasted,
    track: () => undefined,
    usage: () => [],
    trackCommand: () => {},
    useOf: () => undefined,
    commands: () => [],
    onReading: () => () => undefined,
  };
}

test('each limit is told with what was measured', () => {
  const settings = machineSettings(new Map(), { processors: 8, memory: 0 });
  const told = (reading: Partial<MachineReading>) => {
    const passed = passedLimit(monitor(reading, 60_000), settings, 'close')!;
    return [pausedCause(passed), limitReading(passed)];
  };
  const sensors = [{ id: 'z', name: 'sensor-a', temperature: 66.2, critical: 60 }];
  expect(told({ sensors })).toEqual(['sensor-a 66 °C for 60 s', 'sensor-a 66 °C, limit 60']);
  expect(told({ memory: { total: 100, available: 5 } })).toEqual([
    'memory is low: 5 % available',
    '5 % memory available, limit 15',
  ]);
  expect(told({ cpu: 0.92 })).toEqual(['processors at 92 % for 60 s', 'processors 92 %, limit 85']);
});

test('the limit named is the one in force: an override, or what was survived', () => {
  const sensors = [{ id: 'z', name: 'sensor-a', temperature: 66.2, critical: 60 }];
  const settings = machineSettings(new Map(), { processors: 8, memory: 0 });
  const overridden = { ...settings, sensors: { 'sensor-a': { brake: 65 } } };
  const read = monitor({ sensors }, 60_000);
  expect(limitReading(passedLimit(read, overridden, 'brake')!)).toBe('sensor-a 66 °C, limit 65');
  expect(limitReading(passedLimit(read, settings, 'brake', () => 64)!)).toBe(
    'sensor-a 66 °C, limit 64',
  );
});

test('a sensor known to read high does not hide a real one past its limit', () => {
  const sensors = [
    { id: 'a', name: 'sensor-a', temperature: 66, critical: 60 },
    { id: 'b', name: 'board', temperature: 88, critical: 90 },
  ];
  const settings = machineSettings(new Map(), { processors: 8, memory: 0 });
  const trusted = ({ name }: { name: string }) => (name === 'sensor-a' ? 70 : undefined);
  const read = monitor({ sensors }, 60_000);
  expect(limitPassed(read, settings, 'brake', trusted)).toBe('board is too hot');
  const alone = monitor({ sensors: [sensors[0]!] }, 60_000);
  expect(limitPassed(alone, settings, 'brake', trusted)).toBeUndefined();
  expect(limitPassed(alone, settings, 'close', trusted)).toBe('sensor-a is too hot');
});

test('agent_list and session_resume_info tell the room, an orchestrator only the commands of its job', () => {
  const { carnet } = withSession();
  const { id: job } = carnet.jobs.open(SESSION, 'Cart');
  const agent = carnet.agents.start(SESSION, { name: 'cart', task: 't', kind: 'research', job });
  const other = carnet.agents.start(SESSION, { name: 'search', task: 't', kind: 'research' });
  const command = (
    owner: { id: number; name: string } | null,
    text: string,
    session = SESSION,
  ) => ({
    id: text,
    session: { id: session, name: null },
    agent: owner,
    command: text,
    points: 4,
    state: 'running' as const,
    since: carnet.now().toISOString(),
  });
  const room = roomView({
    computed: 8,
    used: 13,
    total: 8,
    limit: 8,
    agents: [
      {
        id: agent.id,
        name: 'cart',
        session: { id: SESSION, name: null },
        now: 1,
        start: 2,
        why: 'command',
      },
    ],
    waits: [],
    commands: [
      command(agent, 'pnpm test'),
      command(other, 'pnpm build'),
      command(null, 'pnpm e2e'),
      command(null, 'elsewhere', 'another-session'),
    ],
  });
  const call = (name: string, caller?: number) =>
    TOOLS.find((one) => one.name === name)!.run(
      carnet,
      SESSION,
      {},
      undefined,
      { room: () => room } as unknown as AgentRuntime,
      caller,
    ).text;
  for (const name of ['agent_list', 'session_resume_info']) {
    const text = call(name);
    expect(text).toContain('Room: 100% reserved, nothing free');
    for (const one of ['pnpm test', 'pnpm build', 'pnpm e2e']) expect(text).toContain(one);
    expect(text).not.toContain('elsewhere');
  }
  expect(call('agent_list')).toContain('[running] [13% reserved]');

  const led = call('agent_list', startLeader(carnet, SESSION, job).id);
  expect(led).toContain('pnpm test');
  expect(led).toContain('Room: 100% reserved');
  expect(led).not.toContain('pnpm e2e');
});

const GIB = 1024 ** 3;
const LIVE = {
  processors: 22,
  memory: 62 * GIB,
  cpu: 41,
  available: 33,
  sensors: [{ id: 'thermal_zone0', name: 'board', temperature: 62.4, critical: 90 }],
};

function machinePage() {
  const env = testHome();
  const global = globalConfigPath(rucherPaths(env).config);
  mkdirSync(dirname(global), { recursive: true });
  writeFileSync(global, '{}\n');
  return { env, global, page: () => settingsList(env, { machine: LIVE }) };
}

test('the Machine page lists the code keys and defaults, with live readings and no pause switch', () => {
  const { page } = machinePage();
  const rows = page().settings.filter((row) => row.category === 'machine');
  expect(rows.map((row) => row.key)).toEqual([
    'machine.points',
    'machine.levels.1',
    'machine.levels.2',
    'machine.levels.3',
    'machine.levels.4',
    'machine.close.margin',
    'machine.close.seconds',
    'machine.close.availableMemory',
    'machine.close.cpu',
    'machine.brake.margin',
    'machine.brake.seconds',
    'machine.brake.availableMemory',
    'machine.sensors',
  ]);
  expect(rows.find((row) => row.key === 'machine.pause')).toBeUndefined();
  expect(rows.find((row) => row.key === 'machine.points')).toMatchObject({
    value: 11,
    default: 11,
  });
  expect(rows.find((row) => row.key === 'machine.close.margin')?.value).toBe(8);
  expect(rows.find((row) => row.key === 'machine.brake.margin')?.value).toBe(4);
  expect(rows.find((row) => row.key === 'machine.close.cpu')?.reading).toBe('41%');
  expect(rows.find((row) => row.key === 'machine.close.availableMemory')?.reading).toBe(
    '33% available',
  );
  expect(rows.find((row) => row.key === 'machine.levels.1')?.value).toMatch(/^Light:/);
  expect(rows.find((row) => row.key === 'machine.sensors')?.value).toEqual([
    {
      sensor: 'board',
      id: 'thermal_zone0',
      reading: '62',
      close: '82',
      brake: '86',
      ignored: false,
    },
  ]);
});

test('a machine write acts at once, and limits refused together keep the server reason', () => {
  const { env, global, page } = machinePage();
  settingsSet(env, { key: 'machine.points', value: '12', machine: LIVE });
  expect(JSON.parse(readFileSync(global, 'utf8')).machine.points).toBe(12);
  expect(page().settings.find((row) => row.key === 'machine.points')?.value).toBe(12);
  settingsSet(env, {
    key: 'machine.sensors',
    machine: LIVE,
    value: [{ sensor: 'board', reading: '62', close: '70', brake: '80', ignored: true }],
  });
  const written = JSON.parse(readFileSync(global, 'utf8')).machine;
  expect(written.sensors).toEqual({ board: { close: 70, brake: 80 } });
  expect(written.ignoredSensors).toEqual(['board']);
  expect(page().settings.find((row) => row.key === 'machine.sensors')?.value).toEqual([
    {
      sensor: 'board',
      id: 'thermal_zone0',
      reading: '62',
      close: '70',
      brake: '80',
      ignored: true,
    },
  ]);
  expect(() =>
    settingsSet(env, { key: 'machine.brake.margin', value: '12', machine: LIVE }),
  ).toThrow('machine.brake.margin (12) must be under machine.close.margin (8)');
});

const sensor = (id: string, name = 'board') => ({ id, name, temperature: 50, critical: 90 });

function sensorPage(
  stored: Record<string, unknown>,
  sensors: (ReturnType<typeof sensor> & { survived?: number })[] = [sensor('z0'), sensor('z1')],
) {
  const { env, global } = machinePage();
  writeFileSync(global, JSON.stringify({ machine: stored }));
  const live = { ...LIVE, sensors };
  const rows = (reading = live) =>
    settingsList(env, { machine: reading }).settings.find((row) => row.key === 'machine.sensors')!
      .value as Record<string, unknown>[];
  /** What a client sends: the read-only cells of every row, and the cells it edited. */
  const save = (edits: Record<string, Record<string, unknown>>, reading = live, shown = rows()) =>
    settingsSet(env, {
      key: 'machine.sensors',
      machine: reading,
      value: shown.map((row) => ({
        sensor: row.sensor,
        id: row.id,
        reading: row.reading,
        ...edits[row.id as string],
      })),
    });
  const written = () => JSON.parse(readFileSync(global, 'utf8')).machine;
  return { env, global, live, rows, save, written };
}

test('of two sensors of the same name, only the edited one is ignored or limited', () => {
  const ignore = sensorPage({});
  expect(ignore.rows().map((row) => [row.sensor, row.id])).toEqual([
    ['board', 'z0'],
    ['board', 'z1'],
  ]);
  ignore.save({ z0: { ignored: true } });
  expect(ignore.written()).toEqual({ ignoredSensors: ['z0'] });
  expect(ignore.rows().map((row) => row.ignored)).toEqual([true, false]);

  const limit = sensorPage({});
  limit.save({ z0: { close: '60' } });
  expect(limit.written()).toEqual({ sensors: { z0: { close: 60 } } });
  expect(limit.rows().map((row) => row.close)).toEqual(['60', '82']);
});

test('unignoring one of the twins ignored by name keeps the other ignored', () => {
  const page = sensorPage({ ignoredSensors: ['board'] });
  page.save({ z0: { ignored: false } });
  expect(page.written()).toEqual({ ignoredSensors: ['z1'] });
});

test('a limit of one twin, set under the shared name, is edited under its id', () => {
  const page = sensorPage({ sensors: { board: { close: 70, brake: 80 } } });
  page.save({ z0: { close: '60' } });
  expect(page.written().sensors).toEqual({
    board: { close: 70, brake: 80 },
    z0: { close: 60, brake: 80 },
  });
  expect(() => page.save({ z1: { close: '', brake: '' } })).toThrow('covers several sensors');
});

test('saving one sensor keeps every other stored limit as it is', () => {
  const stored = {
    z0: { brake: 86 },
    z1: { close: 70.4, brake: 75.6 },
  };
  const page = sensorPage({ sensors: stored, ignoredSensors: ['gone'] }, [
    sensor('z0'),
    sensor('z1'),
    sensor('z2'),
  ]);
  page.save({ z2: { close: '60' } });
  expect(page.written()).toEqual({
    sensors: { ...stored, z2: { close: 60 } },
    ignoredSensors: ['gone'],
  });
  expect(page.rows()[1]).toMatchObject({ close: '70.4', brake: '75.6' });
});

test('a limit stored under a sensor id is edited there', () => {
  const page = sensorPage({ sensors: { z0: { close: 70, brake: 75 } } }, [sensor('z0')]);
  page.save({ z0: { close: '60' } });
  expect(page.written().sensors).toEqual({ z0: { close: 60, brake: 75 } });
  page.save({ z0: { close: '', brake: '' } });
  expect(page.written()).toBeUndefined();
});

test('a sensor missing from one reading is left alone, and editing it is refused', () => {
  const page = sensorPage({ ignoredSensors: ['z1'] });
  const alone = { ...page.live, sensors: [sensor('z0')] };
  const shown = page.rows();
  page.save({ z0: { close: '60' } }, alone, shown);
  expect(page.written()).toEqual({ sensors: { z0: { close: 60 } }, ignoredSensors: ['z1'] });
  page.save({ z0: { close: '65' } }, page.live, page.rows(alone));
  expect(page.written().ignoredSensors).toEqual(['z1']);
  expect(() => page.save({ z1: { close: '60' } }, alone, shown)).toThrow(
    'board is no longer found',
  );
});

test('a limit in the wrong order with the declared one is refused', () => {
  const page = sensorPage({});
  expect(() => page.save({ z0: { close: '88' } })).toThrow('brake (86 °C) must be above close');
  expect(page.written()).toEqual({});
});

test('the brake shown is the learned one, and saving around it does not store it', () => {
  const learned = [{ ...sensor('z0'), survived: 95 }, sensor('z1')];
  const page = sensorPage({}, learned);
  expect(page.rows().map((row) => row.brake)).toEqual(['95 (learned)', '86']);
  page.save({ z0: { ignored: true } });
  page.save({ z1: { close: '60' } });
  expect(page.written()).toEqual({ sensors: { z1: { close: 60 } }, ignoredSensors: ['z0'] });
});

test('a brake learned after the page loaded is not overwritten by what the page showed', () => {
  const page = sensorPage({});
  const shown = page.rows();
  const later = { ...page.live, sensors: [{ ...sensor('z0'), survived: 95 }, sensor('z1')] };
  page.save({ z0: { ignored: true } }, later, shown);
  expect(page.written()).toEqual({ ignoredSensors: ['z0'] });
});

test('with no reading, no point count is given and the sensors are said not read', () => {
  const env = testHome();
  const rows = settingsList(env, {}).settings;
  expect(rows.find((row) => row.key === 'machine.points')).toMatchObject({
    value: null,
    default: null,
    inherited: null,
  });
  expect(rows.find((row) => row.key === 'machine.sensors')).toMatchObject({
    value: [],
    explanation: 'The sensors are not read yet.',
  });
});

test('a twin seen earlier, absent at load and save, is not covered by the write', () => {
  const page = sensorPage({}, [{ ...sensor('z0'), shared: true } as ReturnType<typeof sensor>]);
  page.save({ z0: { ignored: true } });
  page.save({ z0: { close: '94', brake: '98' } });
  expect(page.written()).toEqual({
    sensors: { z0: { close: 94, brake: 98 } },
    ignoredSensors: ['z0'],
  });
});

test('a limit shared by a twin now absent is not cleared', () => {
  const page = sensorPage({ sensors: { board: { close: 70, brake: 80 } } }, [
    { ...sensor('z0'), shared: true } as ReturnType<typeof sensor>,
  ]);
  expect(() => page.save({ z0: { close: '', brake: '' } })).toThrow('covers several sensors');
});

test('editing one limit does not bring a stored one into force', () => {
  const page = sensorPage({ sensors: { z0: { close: 88 } } }, [sensor('z0')]);
  expect(page.rows()[0]).toMatchObject({ close: '82', brake: '86' });
  expect(() => page.save({ z0: { brake: '95' } })).toThrow('close 88 °C is stored but 82 °C');
  expect(page.written()).toEqual({ sensors: { z0: { close: 88 } } });
  page.save({ z0: { close: '' } });
  expect(page.written()).toBeUndefined();
});
