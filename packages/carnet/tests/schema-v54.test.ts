import { expect, test } from 'vite-plus/test';
import {
  agentIdOf,
  clearAgentWaitingForRoom,
  getAgentById,
  markAgentWaitingForRoom,
  migrate,
  moveAgentStatus,
  schemaVersion,
} from '../src/index.ts';
import { addAgent, addSession, AT, databaseAt, testContext } from './jobs-helpers.ts';

test('v54 adds a level and a wait for room, and changes nothing else', () => {
  const db = databaseAt(53);
  addSession(db, 's1');
  addAgent(db, 's1', 'working');
  addAgent(db, 's1', 'done', { status: 'closed' });
  const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  const before = { sessions: rows('sessions'), agents: rows('agents'), events: rows('events') };

  migrate(db, 54);

  expect(schemaVersion(db)).toBe(54);
  expect(rows('sessions')).toEqual(before.sessions);
  expect(rows('events')).toEqual(before.events);
  expect(rows('agents')).toEqual(
    before.agents.map((row) => ({ ...row, level: null, waiting_for_room_since: null })),
  );
  expect(() => db.exec('UPDATE agents SET level = 5')).toThrow(/CHECK/);
});

test('a wait for room keeps its first date, and ends with the status', () => {
  const db = databaseAt();
  addSession(db, 's1');
  addAgent(db, 's1', 'queued');
  const clock = { at: AT };
  const ctx = testContext(db, clock);
  const id = agentIdOf(ctx, 's1', 'queued')!;
  const since = () => getAgentById(ctx, id)!.waitingForRoomSince;

  markAgentWaitingForRoom(ctx, id);
  clock.at = '2026-12-22T01:00:00.000Z';
  markAgentWaitingForRoom(ctx, id);
  expect(since()).toBe(AT);
  clearAgentWaitingForRoom(ctx, id);
  expect(since()).toBeNull();

  markAgentWaitingForRoom(ctx, id);
  moveAgentStatus(ctx, id, 'blocked', null);
  expect(since()).toBeNull();
  // Only an agent still to run can wait.
  markAgentWaitingForRoom(ctx, id);
  expect(since()).toBeNull();
});
