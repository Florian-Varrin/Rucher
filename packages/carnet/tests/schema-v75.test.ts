import { expect, test } from 'vite-plus/test';
import {
  askHeavyCommand,
  endHeavyCommand,
  listCommandsOnCode,
  listHeavyCommands,
  migrate,
  schemaVersion,
  setHeavyCommandCode,
} from '../src/index.ts';
import { AT, databaseAt, testContext } from './jobs-helpers.ts';

test('v75 gives commands a folder and a code, and leaves every row as it was', () => {
  const db = databaseAt(74);
  db.prepare(
    `INSERT INTO load_commands
       (session, agent, agent_name, command, points, asked_at, ended_at, exit_code)
     VALUES ('s1', 3, 'cart', 'pnpm test', 4, ?, ?, 0)`,
  ).run(AT, AT);
  const rows = () => db.prepare('SELECT * FROM load_commands ORDER BY id').all();
  const before = rows();

  migrate(db, 75);

  expect(schemaVersion(db)).toBe(75);
  expect(rows()).toEqual(before.map((row) => ({ ...row, folder: null, code: null })));

  migrate(db);
  const ctx = testContext(db);
  const id = askHeavyCommand(ctx, {
    session: 's1',
    agent: 3,
    agentName: 'cart',
    command: 'pnpm build',
    points: 4,
    folder: '/shop-api',
  });
  endHeavyCommand(ctx, id, { exitCode: 0, usage: null });
  setHeavyCommandCode(ctx, id, 'abc');
  expect(listHeavyCommands(ctx)).toHaveLength(2);
  expect(listCommandsOnCode(ctx, 'abc')).toMatchObject([{ id, folder: '/shop-api' }]);
});
