import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { readChanges } from '@rucher/carnet';
import { V20_KIND_DEFS } from '@rucher/carnet';
import {
  CHANGE_TRIGGER_NAMES,
  MEMORY_DB,
  migrate,
  migrations,
  schemaVersion,
} from '../src/index.ts';
import { SESSION } from './helpers.ts';

const AT = '2026-12-06T00:00:00.000Z';

function count(db: DatabaseSync, table: string): number {
  return (db.prepare(`SELECT count(*) AS c FROM ${table}`).get() as { c: number }).c;
}

function populate(db: DatabaseSync): number {
  db.prepare(
    `INSERT INTO sessions (id, workspace, name, kind, status, created_at, last_active_at)
     VALUES (?, 'shop', 'shop', 'active', 'idle', ?, ?)`,
  ).run(SESSION, AT, AT);
  db.prepare(
    `INSERT INTO agents (session, name, task, status, kind, kind_def, started_at, updated_at)
     VALUES (?, 'audit', 't', 'review', 'review', ?, ?, ?)`,
  ).run(SESSION, JSON.stringify(V20_KIND_DEFS.review), AT, AT);
  const agent = (db.prepare("SELECT id FROM agents WHERE name = 'audit'").get() as { id: number })
    .id;
  const finding = db.prepare(
    `INSERT INTO review_findings (agent_id, n, severity, text) VALUES (?, ?, 'to_fix', 'x')`,
  );
  finding.run(agent, 1);
  finding.run(agent, 2);
  return agent;
}

function triggerNames(db: DatabaseSync): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]
  ).map((row) => row.name);
}

test('v26 keeps a populated v25 database and puts discussions in the feed', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 25);
  const agent = populate(db);
  db.prepare(
    `INSERT INTO discussions (agent_id, item, n, opened_at) VALUES (?, 'finding', 1, ?)`,
  ).run(agent, AT);
  const before = count(db, 'changes');

  migrate(db, 26);
  expect(schemaVersion(db)).toBe(26);
  expect(count(db, 'agents')).toBe(1);
  expect(count(db, 'review_findings')).toBe(2);
  expect(count(db, 'discussions')).toBe(1);
  expect(count(db, 'changes')).toBe(before);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(triggerNames(db)).toEqual(
    expect.arrayContaining(
      CHANGE_TRIGGER_NAMES.filter((name) => !/^(launch_proposals|jobs|passed_up)_/.test(name)),
    ),
  );

  db.prepare(
    `INSERT INTO discussions (agent_id, item, n, opened_at) VALUES (?, 'finding', 2, ?)`,
  ).run(agent, AT);
  db.prepare("UPDATE discussions SET settled_at = ?, outcome = 'fix' WHERE n = 1").run(AT);
  expect(readChanges(db, 'shop', 0).filter((change) => change.entity === 'discussion')).toEqual([
    expect.objectContaining({
      session: SESSION,
      id: '2',
      op: 'insert',
      payload: { agent, item: 'finding', n: 2, settled: 0 },
    }),
    expect.objectContaining({
      session: SESSION,
      id: '1',
      op: 'update',
      payload: { agent, item: 'finding', n: 1, settled: 1 },
    }),
  ]);

  const seq = count(db, 'changes');
  db.prepare('DELETE FROM agents WHERE id = ?').run(agent);
  expect(readChanges(db, 'shop', seq).map((change) => change.entity)).not.toContain('discussion');
});

test('a v24 database still migrates through v26', () => {
  const db = new DatabaseSync(MEMORY_DB);
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db, 24);
  populate(db);
  migrate(db);
  expect(schemaVersion(db)).toBe(migrations.length);
  expect(count(db, 'review_findings')).toBe(2);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(triggerNames(db)).toEqual(
    expect.arrayContaining(
      CHANGE_TRIGGER_NAMES.filter((name) => !/^(launch_proposals|jobs|passed_up)_/.test(name)),
    ),
  );
});
