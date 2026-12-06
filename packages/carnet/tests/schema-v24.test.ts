import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { V20_KIND_DEFS } from '../src/db/v20-kind-defs.ts';
import { Carnet, MEMORY_DB, migrate, schemaVersion } from '../src/index.ts';
import { SESSION, tempDirectory, testHome, testWorkspace } from './helpers.ts';

const AT = '2026-12-06T00:00:00.000Z';

function producesOf(db: DatabaseSync, name: string): unknown {
  const row = db.prepare('SELECT kind_def FROM agents WHERE name = ?').get(name) as {
    kind_def: string;
  };
  return JSON.parse(row.kind_def).produces;
}

test('v24 adds questions to a frozen implement snapshot only', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 23);
  const implement = V20_KIND_DEFS.implement as { produces: string[] };
  const declared = {
    ...implement,
    name: 'patch',
    produces: { declared: ['worktree'] },
  };
  const already = { ...implement, produces: ['worktree', 'questions'] };
  const custom = { ...implement, name: 'build', produces: ['worktree', 'plan'] };
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, created_at, last_active_at)
     VALUES (?, 'shop', 'shop', 'active', 'idle', ?, ?)`,
  ).run(SESSION, AT, AT);
  const insert = db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, kind_def, started_at, updated_at)
     VALUES (?, ?, 't', 'running', ?, ?, ?, ?)`,
  );
  insert.run(SESSION, 'cart', 'implement', JSON.stringify(implement), AT, AT);
  insert.run(SESSION, 'patch', 'patch', JSON.stringify(declared), AT, AT);
  insert.run(SESSION, 'kept', 'implement', JSON.stringify(already), AT, AT);
  insert.run(SESSION, 'build', 'build', JSON.stringify(custom), AT, AT);
  insert.run(SESSION, 'look', 'research', JSON.stringify(V20_KIND_DEFS.research), AT, AT);

  migrate(db, 24);
  expect(schemaVersion(db)).toBe(24);
  expect(producesOf(db, 'cart')).toEqual(['questions', 'worktree']);
  expect(producesOf(db, 'patch')).toEqual({ declared: ['worktree'] });
  expect(producesOf(db, 'kept')).toEqual(['worktree', 'questions']);
  expect(producesOf(db, 'build')).toEqual(['worktree', 'plan']);
  expect(producesOf(db, 'look')).toEqual(['report']);

  migrate(db);
  const root = tempDirectory();
  mkdirSync(join(root, 'api'));
  const reportPath = join(root, 'report.md');
  writeFileSync(reportPath, '## Done\n\nx\n');
  const carnet = new Carnet(db, testWorkspace(root), {
    env: testHome(),
    now: () => new Date(AT),
  });
  const questions = [{ text: 'Which?', recommendation: 'the first' }];
  carnet.agents.finishWith(SESSION, 'cart', { reportPath, questions });
  expect(carnet.questions.list(SESSION, 'cart')).toHaveLength(1);
  expect(carnet.agents.get(SESSION, 'cart')?.status).toBe('answer');
  expect(() => carnet.agents.finishWith(SESSION, 'look', { reportPath, questions })).toThrow(
    /not questions/,
  );
  expect(carnet.agents.get(SESSION, 'look')?.status).toBe('running');
  expect(carnet.questions.list(SESSION, 'look')).toEqual([]);
});
