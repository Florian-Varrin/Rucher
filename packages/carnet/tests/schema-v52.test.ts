import { expect, test } from 'vite-plus/test';
import { getSession, migrate, schemaVersion } from '../src/index.ts';
import { addAgent, addSession, databaseAt, testContext } from './jobs-helpers.ts';

test('v52 adds the chosen age, empty, and leaves every row as it was', () => {
  const db = databaseAt(51);
  addSession(db, 's1');
  addSession(db, 's2');
  db.prepare("UPDATE sessions SET name = 'cache', kind = 'active' WHERE id = 's2'").run();
  addAgent(db, 's1', 'cart');
  const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  const before = { sessions: rows('sessions'), agents: rows('agents'), changes: rows('changes') };

  migrate(db, 52);

  expect(schemaVersion(db)).toBe(52);
  expect(rows('sessions')).toEqual(
    before.sessions.map((row) => ({ ...row, chosen_age: null, chosen_age_at: null })),
  );
  expect(rows('agents')).toEqual(before.agents);
  expect(rows('changes')).toEqual(before.changes);
  migrate(db);
  expect(getSession(testContext(db), 's2')).toMatchObject({ chosenAge: null, chosenAgeAt: null });
});
