import { expect, test } from 'vite-plus/test';
import { agentIdOf, getAgentById, migrate, schemaVersion } from '../src/index.ts';
import { addAgent, addSession, AT, databaseAt, testContext } from './jobs-helpers.ts';

test('v53 marks down the agents whose note said they were stopped, and changes nothing else', () => {
  const db = databaseAt(52);
  addSession(db, 's1');
  const noted = (name: string, note: string | null, fields: { status?: string } = {}) => {
    const id = addAgent(db, 's1', name, fields);
    db.prepare('UPDATE agents SET note = ? WHERE id = ?').run(note, id);
    return id;
  };
  noted('restarted', 'stopped: server restarted');
  noted('closed-session', 'stopped: session closed');
  noted('working', 'writing src/cache.ts');
  noted('silent', null);
  noted('waiting-on-ci', 'stopped: waiting on CI');
  noted('failed', 'did not resume: claude not found');
  noted('answered', 'stopped: server restarted', { status: 'apply' });
  noted('done', 'stopped: session closed', { status: 'closed' });
  const pending = noted('reporting', 'stopped: server restarted');
  db.prepare("UPDATE agents SET pending_status = 'review' WHERE id = ?").run(pending);
  const rows = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  const before = { sessions: rows('sessions'), agents: rows('agents'), events: rows('events') };
  const causes: Record<string, string> = {
    restarted: 'server restarted',
    'closed-session': 'session closed',
  };

  migrate(db, 53);

  expect(schemaVersion(db)).toBe(53);
  expect(rows('sessions')).toEqual(before.sessions);
  expect(rows('events')).toEqual(before.events);
  expect(rows('agents')).toEqual(
    before.agents.map((row) => {
      const cause = causes[row.name as string];
      return {
        ...row,
        stop_kind: cause ? 'down' : null,
        stop_cause: cause ?? null,
        stopped_at: cause ? AT : null,
      };
    }),
  );
  const ctx = testContext(db);
  expect(getAgentById(ctx, agentIdOf(ctx, 's1', 'restarted')!)!.stopped).toEqual({
    kind: 'down',
    cause: 'server restarted',
    since: AT,
  });
});
