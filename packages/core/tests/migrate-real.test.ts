import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { V20_KIND_DEFS } from '@rucher/carnet';
import {
  Carnet,
  CHANGE_TRIGGER_NAMES,
  MEMORY_DB,
  migrate,
  migrations,
  openDatabase,
  schemaVersion,
  SEARCH_TRIGGER_NAMES,
} from '../src/index.ts';
import { makeClock, tempDirectory, testHome, testWorkspace } from './helpers.ts';

const UNGUARDED = { beforeMigration: () => {} };

const FIXTURE = readFileSync(new URL('fixtures/v19.sql', import.meta.url), 'utf8');
const SHOP = '0360889d-99c7-4c8f-8447-50ce30696e5a';

function v19File(): string {
  const path = join(tempDirectory(), 'carnet.db');
  const db = new DatabaseSync(path);
  db.exec(FIXTURE);
  db.close();
  return path;
}

function tableCounts(db: DatabaseSync): Record<string, number> {
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_index%' ORDER BY name`,
    )
    .all() as { name: string }[];
  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      (db.prepare(`SELECT count(*) AS c FROM "${name}"`).get() as { c: number }).c,
    ]),
  );
}

function schemaOf(db: DatabaseSync): string[] {
  return (
    db.prepare('SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name').all() as {
      sql: string;
    }[]
  ).map((row) => row.sql);
}

test('the v19 fixture still matches migrations 1 to 19', () => {
  const fixture = new DatabaseSync(MEMORY_DB);
  fixture.exec(FIXTURE);
  const fresh = new DatabaseSync(MEMORY_DB);
  migrate(fresh, 19);
  expect(schemaVersion(fixture)).toBe(19);
  // The live search triggers no longer cover notes, which the last migration drops.
  const withoutNoteSearch = (db: DatabaseSync) =>
    schemaOf(db).filter((sql) => !sql.startsWith('CREATE TRIGGER notes_search_'));
  expect(withoutNoteSearch(fixture)).toEqual(withoutNoteSearch(fresh));
});

test('a populated v19 database migrates to the current schema whole', () => {
  const path = v19File();
  const before = new DatabaseSync(path);
  const counts = tableCounts(before);
  const { noteDocs } = before
    .prepare("SELECT count(*) AS noteDocs FROM search_docs WHERE source = 'note'")
    .get() as { noteDocs: number };
  before.close();
  expect(noteDocs).toBeGreaterThan(0);
  counts.search_docs = (counts.search_docs ?? 0) - noteDocs;
  expect(counts.agents).toBe(12);

  const db = openDatabase(path, UNGUARDED);
  expect(schemaVersion(db)).toBe(migrations.length);
  const after = tableCounts(db);
  const dropped = ['notes', 'note_repos', 'note_citations', 'active_days', 'session_repos'];
  for (const [table, count] of Object.entries(counts)) {
    expect(after[table], table).toBe(dropped.includes(table) ? undefined : count);
  }
  expect(after).toMatchObject({ workflow_runs: 0, discussions: 0 });
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  expect(db.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
  expect(() =>
    db.prepare("INSERT INTO search_index (search_index) VALUES ('integrity-check')").run(),
  ).not.toThrow();

  const agents = db.prepare('SELECT id, kind, kind_def FROM agents ORDER BY id').all() as {
    id: number;
    kind: string;
    kind_def: string | null;
  }[];
  expect(agents.filter((agent) => agent.kind_def === null)).toEqual([]);
  for (const agent of agents) {
    const definition = JSON.parse(agent.kind_def!) as { name: string; produces?: string[] };
    expect(definition.name, `agent ${agent.id}`).toBe(agent.kind);
    if (agent.kind === 'implement') expect(definition.produces).toEqual(['questions', 'changes']);
  }
  expect(JSON.parse(agents.find((agent) => agent.kind === 'security')!.kind_def!)).toMatchObject({
    layer: 'workspace',
    contract: 'Audit the change.',
  });
  expect(JSON.parse(agents.find((agent) => agent.id === 4)!.kind_def!)).toEqual(
    V20_KIND_DEFS.review,
  );

  const triggers = (
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]
  ).map((row) => row.name);
  expect(triggers).toEqual(
    expect.arrayContaining([
      ...SEARCH_TRIGGER_NAMES,
      ...CHANGE_TRIGGER_NAMES,
      'agents_later_release',
      'agents_job_state',
      'agents_job_state_insert',
      'workflow_runs_job_state',
      'workflow_runs_job_state_insert',
    ]),
  );
  db.close();
});

test('Carnet reads and writes a database migrated from v19', () => {
  const root = tempDirectory();
  const path = v19File();
  const carnet = new Carnet(openDatabase(path, UNGUARDED), testWorkspace(root, 'shop'), {
    now: makeClock('2026-11-05T08:00:00.000Z'),
    env: testHome(),
  });
  const session = carnet.sessions.require(SHOP);
  const view = carnet.status.session(session);
  expect(view.waiting.map((line) => line.name).sort()).toEqual([
    'audit',
    'cache-impl-check',
    'ttl',
  ]);
  expect(carnet.agents.require(SHOP, 'cache-why').id).toBe(12);
  const found = carnet.search.find('Redis');
  expect(found.sessions.map((match) => match.session.id)).toEqual([SHOP]);

  const seq = carnet.changes.lastSeq();
  carnet.agents.update(SHOP, 'purge', { status: 'running', note: 'refill locked' });
  expect(carnet.changes.since(seq).map((change) => change.entity)).toContain('agent');
  const review = carnet.agents.require(SHOP, 'cache-impl-check');
  carnet.discussions.open(review.id, 'finding', [3]);
  expect(carnet.discussions.openOf(review.id)).toHaveLength(1);
  carnet.close();
});
