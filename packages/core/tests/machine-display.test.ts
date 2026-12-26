import { expect, test } from 'vite-plus/test';
import {
  enrichStatusView,
  limitReading,
  passedLimit,
  pausedCause,
  renderAgentListLine,
  renderSections,
} from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';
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
  const cause = 'acpitz 100 °C for 25 s';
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
    nearFor: () => lasted,
    track: () => undefined,
    usage: () => [],
    onReading: () => () => undefined,
  };
}

test('each limit is told with what was measured', () => {
  const limit = { margin: 8, seconds: 20, availableMemory: 15, cpu: 85 };
  const told = (reading: Partial<MachineReading>) => {
    const passed = passedLimit(monitor(reading, 25_000), limit, [])!;
    return [pausedCause(passed), limitReading(passed)];
  };
  const sensors = [{ id: 'z', name: 'SEN2', temperature: 88.2, critical: 80 }];
  expect(told({ sensors })).toEqual(['SEN2 88 °C for 25 s', 'SEN2 88 °C, limit 80']);
  expect(told({ memory: { total: 100, available: 5 } })).toEqual([
    'memory is low: 5 % available',
    '5 % memory available, limit 15',
  ]);
  expect(told({ cpu: 0.92 })).toEqual(['processors at 92 % for 25 s', 'processors 92 %, limit 85']);
});
