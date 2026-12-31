import { expect, test } from 'vite-plus/test';
import { listLoadWaits, migrate, schemaVersion, startLoadWait } from '../src/index.ts';
import { addAgent, addSession, databaseAt, testContext } from './jobs-helpers.ts';

test('v70 keeps the rows of a v69 database and adds an empty load journal', () => {
  const db = databaseAt(69);
  addSession(db, 's1');
  const agent = addAgent(db, 's1', 'cache');
  const rows = () => [
    db.prepare('SELECT * FROM sessions').all(),
    db.prepare('SELECT * FROM agents').all(),
  ];
  const before = rows();

  migrate(db, 70);

  expect(schemaVersion(db)).toBe(70);
  expect(rows()).toEqual(before);
  const ctx = testContext(db);
  expect(listLoadWaits(ctx)).toEqual([]);
  startLoadWait(
    ctx,
    { session: 's1', agent, agentName: 'cache', command: null, points: 4 },
    'the room is full',
    { reading: null, holders: [], total: 8, ceiling: 8 },
  );
  expect(listLoadWaits(ctx)).toMatchObject([{ agent, steps: [{ reason: 'the room is full' }] }]);
});
