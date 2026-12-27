import { expect, test } from 'vite-plus/test';
import {
  addGestureLines,
  failGestureLines,
  listAgentLines,
  listGestureLines,
  migrate,
  purgeAgentLines,
  schemaVersion,
} from '../src/index.ts';
import { addSession, AT, databaseAt, testContext } from './jobs-helpers.ts';

function populated() {
  const db = databaseAt(56);
  addSession(db, 's1');
  db.prepare(
    `INSERT INTO agent_lines (id, session, agent, at, text, job)
     VALUES ('l1', 's1', 'cart', ?, 'is planning', NULL)`,
  ).run(AT);
  return db;
}

const rows = (db: ReturnType<typeof databaseAt>, table: string) =>
  db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();

test('v57 adds the gesture of an agent line, and changes nothing else', () => {
  const db = populated();
  const tables = ['sessions', 'agents', 'events', 'changes', 'agent_lines'];
  const before = Object.fromEntries(tables.map((table) => [table, rows(db, table)]));

  migrate(db, 57);

  expect(schemaVersion(db)).toBe(57);
  for (const table of tables) {
    expect(rows(db, table), table).toEqual(
      before[table]!.map((row) =>
        table === 'agent_lines' ? { ...row, gesture: null } : { ...row },
      ),
    );
  }
});

test('a gesture stands apart from the log, can turn into a failure and is kept', () => {
  const db = populated();
  migrate(db);
  const ctx = testContext(db);
  const [made] = addGestureLines(ctx, 's1', ['cart'], {
    action: 'start',
    by: 'session',
    call: 'toolu_1',
  });
  failGestureLines(ctx, [made!.id], 'no room');
  expect(listGestureLines(ctx, 's1')).toEqual([{ ...made, failed: true, reason: 'no room' }]);
  expect(listAgentLines(ctx, 's1').map((line) => line.id)).toEqual(['l1']);
  purgeAgentLines(ctx, -1);
  expect(listAgentLines(ctx, 's1')).toEqual([]);
  expect(listGestureLines(ctx, 's1')).toHaveLength(1);
});
