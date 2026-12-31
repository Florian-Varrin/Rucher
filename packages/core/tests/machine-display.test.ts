import { expect, test } from 'vite-plus/test';
import {
  enrichStatusView,
  limitPassed,
  limitReading,
  passedLimit,
  pausedCause,
  renderAgentListLine,
  renderSections,
} from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';
import { machineSettings } from '@rucher/config';
import type { MachineMonitor, MachineReading } from '@rucher/system';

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

test('an agent that waits for room says its level, in the list, the pane and the view', () => {
  const { carnet, agent, listed, pane, served } = setup();
  carnet.agents.waitForRoom(agent.id);
  carnet.agents.moveStatus(agent.id, 'running', 'waiting for room: the room is full');
  const level = served().level;
  const hold = `waiting for room (level ${level})`;

  expect(listed()).toContain(`[running] [${hold}] — the room is full`);
  expect(pane()).toContain(`${hold} — the room is full`);
  expect(served().doing).toBe(hold);
  expect(served().forceStart).toBeUndefined();
  expect(served('the room is full').forceStart!.question).toContain(
    `waits for room (level ${level}): the room is full.`,
  );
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
  expect(served().forceStart!.question).toContain(cause);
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
