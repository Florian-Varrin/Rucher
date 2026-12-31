import { expect, test } from 'vite-plus/test';
import {
  addRaiseProposal,
  addSpareWaits,
  lastRaiseProposal,
  mergeRaiseSessions,
  migrate,
  purgeLoadJournal,
  readChanges,
  schemaVersion,
  spareWaits,
} from '../src/index.ts';
import { addAgent, addSession, AT, databaseAt, testContext } from './jobs-helpers.ts';

const spare = { waited: 90_000, cpu: 0.4, memory: 0.5 };

test('v71 keeps the rows of a v70 database, and tells a proposal in each of its sessions', () => {
  const db = databaseAt(70);
  addSession(db, 's1');
  addSession(db, 's2');
  addAgent(db, 's1', 'cache');
  const rows = () => [
    db.prepare('SELECT * FROM sessions').all(),
    db.prepare('SELECT * FROM agents').all(),
  ];
  const before = rows();

  migrate(db, 71);

  expect(schemaVersion(db)).toBe(71);
  expect(rows()).toEqual(before);
  const ctx = testContext(db);
  expect(lastRaiseProposal(ctx)).toBeUndefined();
  const since = readChanges(db, null, 0).at(-1)?.seq ?? 0;
  addRaiseProposal(ctx, { ...spare, from: 8, to: 10, sessions: ['s1', 's2'] });
  expect(
    readChanges(db, null, since).map(({ entity, session, op }) => [entity, session, op]),
  ).toEqual([
    ['raise_proposal', 's1', 'insert'],
    ['raise_proposal', 's2', 'insert'],
  ]);
  mergeRaiseSessions(ctx, 's1', 's2');
  expect(lastRaiseProposal(ctx)).toMatchObject({ from: 8, to: 10, sessions: ['s2'], answer: null });
});

test('spare waits add up by limit and period, and go after 30 days', () => {
  const clock = { at: AT };
  const ctx = testContext(databaseAt(), clock);
  const wait = { ...spare, at: AT, session: 's1', points: 8 };
  addSpareWaits(ctx, [
    wait,
    { ...wait, session: 's2', cpu: 0.5, memory: 0.4 },
    { ...wait, points: 10 },
    { ...wait, at: '2026-12-01T00:00:00.000Z' },
  ]);
  const sum = spareWaits(ctx, '2026-12-15T00:00:00.000Z', 8)!;
  expect(sum).toMatchObject({ waited: 180_000, cpu: 0.5, memory: 0.4 });
  expect(sum.sessions.toSorted()).toEqual(['s1', 's2']);
  expect(spareWaits(ctx, AT, 12)).toBeUndefined();
  clock.at = '2027-01-10T00:00:00.000Z';
  expect(purgeLoadJournal(ctx)).toBe(1);
});
