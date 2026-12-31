import type { MachineReading } from '@rucher/system';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { Carnet, openDatabase } from '../src/index.ts';
import { tempDirectory, testHome } from './helpers.ts';

test('the load journal survives a restart and is purged after 30 days', () => {
  const path = join(tempDirectory(), 'carnet.db');
  let now = new Date('2026-12-01T10:00:00.000Z');
  const open = () =>
    new Carnet(openDatabase(path, { beforeMigration: () => {} }), null, {
      now: () => now,
      env: testHome(),
    });
  const reading: MachineReading = {
    at: now.getTime(),
    cpu: 0.4,
    processors: 16,
    memory: { total: 32, available: 20 },
    sensors: [{ id: 'k10', name: 'Tctl', temperature: 60, critical: 100 }],
  };
  const owner = { session: 's1', agent: 3, agentName: 'cart' };
  const before = open();
  const command = before.loadJournal.askCommand({ ...owner, command: 'pnpm test', points: 4 });
  const wait = before.loadJournal.startWait({ ...owner, command, points: 4 }, 'the room is full', {
    reading,
    holders: [],
    total: 8,
    ceiling: 8,
  });
  before.close();

  const after = open();
  expect(after.loadJournal.openWaits().map(({ id }) => id)).toEqual([wait]);
  expect(after.loadJournal.openCommands().map(({ id }) => id)).toEqual([command]);
  after.loadJournal.endWait(wait, 'started');
  after.loadJournal.startCommand(command);
  after.loadJournal.endCommand(command, { exitCode: 0, usage: null });
  expect(after.loadJournal.purge()).toBe(0);
  now = new Date('2027-01-01T10:00:00.000Z');
  expect(after.loadJournal.purge()).toBe(2);
  expect(after.loadJournal.waits()).toEqual([]);
  expect(after.loadJournal.commands()).toEqual([]);
  after.close();
});
