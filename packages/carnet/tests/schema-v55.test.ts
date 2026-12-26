import { expect, test } from 'vite-plus/test';
import {
  agentIdOf,
  getAgentById,
  keepRoomEntry,
  listRoomEntries,
  migrate,
  moveAgentStatus,
  schemaVersion,
} from '../src/index.ts';
import { addAgent, addSession, databaseAt, testContext } from './jobs-helpers.ts';

test('v55 adds the place in the queue for room, and changes nothing else', () => {
  const db = databaseAt(54);
  addSession(db, 's1');
  addAgent(db, 's1', 'working');
  addAgent(db, 's1', 'done', { status: 'closed' });
  db.exec(`UPDATE agents SET level = 3, waiting_for_room_since = '2026-12-22T00:00:00.000Z'`);
  const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  const before = { sessions: rows('sessions'), agents: rows('agents'), events: rows('events') };

  migrate(db, 55);

  expect(schemaVersion(db)).toBe(55);
  expect(rows('sessions')).toEqual(before.sessions);
  expect(rows('events')).toEqual(before.events);
  expect(rows('agents')).toEqual(
    before.agents.map((row) => ({ ...row, queued_waits_since: null })),
  );
  expect(rows('room_queue')).toEqual([]);
});

test('a place in the queue outlives a change of status, and a closed agent has none', () => {
  const db = databaseAt();
  addSession(db, 's1');
  addAgent(db, 's1', 'queued');
  const ctx = testContext(db);
  const id = agentIdOf(ctx, 's1', 'queued')!;
  const since = '2026-12-22T00:00:00.000Z';

  keepRoomEntry(ctx, id, { waitsSince: since });
  moveAgentStatus(ctx, id, 'discussing', null);
  expect(getAgentById(ctx, id)!.waitingForRoomSince).toBe(since);
  expect(listRoomEntries(ctx)).toEqual([{ id, session: 's1', entry: { waitsSince: since } }]);
  moveAgentStatus(ctx, id, 'closed', null);
  expect(listRoomEntries(ctx)).toEqual([]);
});
