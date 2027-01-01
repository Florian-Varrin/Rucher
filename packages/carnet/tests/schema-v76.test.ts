import { expect, test } from 'vite-plus/test';
import {
  addRaiseProposal,
  addSpareWaits,
  lastRaiseProposal,
  migrate,
  noteMachineLimit,
  schemaVersion,
} from '../src/index.ts';
import { addAgent, addSession, AT, databaseAt, testContext } from './jobs-helpers.ts';

test('v76 keeps each limit in force and leaves every row as it was', () => {
  const clock = { at: AT };
  const db = databaseAt(75);
  const ctx = testContext(db, clock);
  addSession(db, 's1');
  addAgent(db, 's1', 'cache');
  addSpareWaits(ctx, [{ at: AT, session: 's1', points: 8, waited: 1, cpu: 0.4, memory: 0.5 }]);
  const offer = { from: 8, to: 10, waited: 1, cpu: 0.4, memory: 0.5, sessions: ['s1'] };
  addRaiseProposal(ctx, offer);
  const tables = ['sessions', 'agents', 'load_spare_waits', 'raise_proposals'];
  const rows = () => tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all());
  const before = rows();
  expect(before.map((all) => all.length)).toEqual([1, 1, 1, 1]);

  migrate(db, 76);

  expect(schemaVersion(db)).toBe(76);
  expect(rows()).toEqual(before);

  // The first one kept is no change.
  expect(noteMachineLimit(ctx, 8)).toEqual({ at: AT, changed: false });
  expect(lastRaiseProposal(ctx)).toBeDefined();
  clock.at = '2027-01-10T00:00:00.000Z';
  expect(noteMachineLimit(ctx, 8)).toEqual({ at: AT, changed: false });
  expect(noteMachineLimit(ctx, 10)).toEqual({ at: clock.at, changed: true });
  expect(lastRaiseProposal(ctx)).toBeUndefined();
  expect(db.prepare('SELECT points FROM machine_limits').all()).toHaveLength(2);
});
