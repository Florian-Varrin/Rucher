import { expect, test } from 'vite-plus/test';
import { migrate, schemaVersion } from '../src/index.ts';
import { addAgent, addSession, databaseAt } from './jobs-helpers.ts';

test('v60 adds the unread messages of agents to a v59 database, and drops them with their agent', () => {
  const db = databaseAt(59);
  addSession(db, 's1');
  const agent = addAgent(db, 's1', 'look');
  const agents = () =>
    db
      .prepare('SELECT * FROM agents')
      .all()
      .map((row) => ({ ...row }));
  const before = agents();
  migrate(db, 60);
  expect(schemaVersion(db)).toBe(60);
  expect(agents()).toEqual(before);
  const keep = db.prepare('INSERT INTO agent_messages (agent_id, id, entry) VALUES (?, ?, ?)');
  keep.run(agent, 'm1', '{}');
  expect(() => keep.run(agent, 'm1', '{}')).toThrow();
  db.exec('PRAGMA foreign_keys = ON');
  db.prepare('DELETE FROM agents WHERE id = ?').run(agent);
  expect(db.prepare('SELECT count(*) AS n FROM agent_messages').get()).toMatchObject({ n: 0 });
});
