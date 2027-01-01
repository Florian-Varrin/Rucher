import { expect, test } from 'vite-plus/test';
import { agentIdOf, getAgentById, migrate, schemaVersion } from '../src/index.ts';
import { addAgent, addSession, AT, databaseAt, testContext } from './jobs-helpers.ts';

test('v72 marks agents whose note said they were stopped on request as paused', () => {
  const db = databaseAt(71);
  addSession(db, 's1');
  const noted = (name: string, note: string | null, fields: { status?: string } = {}) => {
    const id = addAgent(db, 's1', name, fields);
    db.prepare('UPDATE agents SET note = ? WHERE id = ?').run(note, id);
    return id;
  };
  noted('held', 'stopped on request');
  noted('working', 'writing src/cache.ts');
  noted('silent', null);
  noted('answered', 'stopped on request', { status: 'apply' });
  const pending = noted('reporting', 'stopped on request');
  db.prepare("UPDATE agents SET pending_status = 'review' WHERE id = ?").run(pending);
  const paused = noted('hot', 'paused: board 83 °C');
  db.prepare(
    "UPDATE agents SET stop_kind = 'paused', stop_cause = 'board 83 °C', stopped_at = ? WHERE id = ?",
  ).run(AT, paused);
  const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  const before = { sessions: rows('sessions'), agents: rows('agents'), events: rows('events') };

  migrate(db, 72);

  expect(schemaVersion(db)).toBe(72);
  expect(rows('sessions')).toEqual(before.sessions);
  expect(rows('events')).toEqual(before.events);
  expect(rows('agents')).toEqual(
    before.agents.map((row) =>
      row.name === 'held'
        ? {
            ...row,
            note: null,
            stop_kind: 'paused',
            stop_cause: 'on request',
            stopped_at: AT,
          }
        : row,
    ),
  );
  const ctx = testContext(db);
  expect(getAgentById(ctx, agentIdOf(ctx, 's1', 'held')!)!.stopped).toEqual({
    kind: 'paused',
    cause: 'on request',
    since: AT,
  });
});
