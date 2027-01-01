import { expect, test } from 'vite-plus/test';
import {
  archiveSessionRow,
  archiveWorkspaceSessions,
  clearDetachedSpec,
  findDetachedSpec,
  listDetachedSpecs,
  markDetachedSpecRemoved,
  mergeSessions,
  mergeWorkspaceRows,
  migrate,
  purgeSessions,
  readChanges,
  recordDetachedSpec,
  renameWorkspaceRows,
  restoreDetachedSpec,
  rewriteRunDirectory,
  schemaVersion,
} from '../src/index.ts';
import { addAgent, addSession, AT, databaseAt, testContext } from './jobs-helpers.ts';

const INDEX = 'rucher-index.yaml';

function attach(
  db: ReturnType<typeof databaseAt>,
  session: string,
  path: string,
  agentId: number | null = null,
): void {
  db.prepare(
    `INSERT INTO spec_folders (session, agent_id, path, index_file, added_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(session, agentId, path, INDEX, AT);
}

function folders(db: ReturnType<typeof databaseAt>): unknown[] {
  return db
    .prepare('SELECT session, agent_id, path, index_file FROM spec_folders ORDER BY id')
    .all();
}

function detached(db: ReturnType<typeof databaseAt>): unknown[] {
  return db
    .prepare(
      `SELECT workspace, path, index_file, place, session_id, session_name, agent_name
       FROM detached_specs ORDER BY id`,
    )
    .all();
}

test('v73 keeps other rows, live specs stay, archived ones move, a shared folder is one row', () => {
  const db = databaseAt(72);
  addSession(db, 'live');
  addSession(db, 'old');
  addSession(db, 'older');
  db.prepare("UPDATE sessions SET name = 'cart' WHERE id = 'live'").run();
  db.prepare("UPDATE sessions SET name = 'gone', archived_at = ? WHERE id = 'old'").run(AT);
  db.prepare("UPDATE sessions SET name = 'past', archived_at = ? WHERE id = 'older'").run(
    '2026-12-21T00:00:00.000Z',
  );
  const agent = addAgent(db, 'old', 'look');
  attach(db, 'live', '/shop-api/specs');
  attach(db, 'old', '/shop-api/specs');
  attach(db, 'older', '/shop-api/specs');
  attach(db, 'old', '/shop-web/specs', agent);
  const others = () => [
    db.prepare('SELECT id, name, archived_at FROM sessions ORDER BY id').all(),
    db.prepare('SELECT id, session, name FROM agents ORDER BY id').all(),
  ];
  const before = others();

  migrate(db, 73);

  expect(schemaVersion(db)).toBe(73);
  expect(others()).toEqual(before);
  expect(folders(db)).toEqual([
    { session: 'live', agent_id: null, path: '/shop-api/specs', index_file: INDEX },
  ]);
  expect(detached(db)).toEqual([
    {
      workspace: 'shop',
      path: '/shop-api/specs',
      index_file: INDEX,
      place: 'session',
      session_id: 'old',
      session_name: 'gone',
      agent_name: null,
    },
    {
      workspace: 'shop',
      path: '/shop-web/specs',
      index_file: INDEX,
      place: 'agent',
      session_id: 'old',
      session_name: 'gone',
      agent_name: 'look',
    },
  ]);
});

test('record, list, find, clear, mark removed and restore a detached spec', () => {
  const ctx = testContext(databaseAt());
  const row = recordDetachedSpec(ctx, {
    workspace: 'shop',
    path: '~/specs',
    indexFile: INDEX,
    place: 'workspace',
  });
  expect(listDetachedSpecs(ctx, 'shop')).toEqual([row]);
  expect(findDetachedSpec(ctx, 'shop', '~/specs', INDEX)).toEqual(row);
  recordDetachedSpec(ctx, {
    workspace: 'shop',
    path: '~/specs',
    indexFile: INDEX,
    place: 'session',
    sessionId: 's1',
    sessionName: 'cart',
  });
  expect(findDetachedSpec(ctx, 'shop', '~/specs', INDEX)).toMatchObject({
    place: 'session',
    sessionId: 's1',
    sessionName: 'cart',
  });
  markDetachedSpecRemoved(ctx, 'shop', '~/specs', INDEX);
  expect(findDetachedSpec(ctx, 'shop', '~/specs', INDEX)?.removedAt).toBe(AT);
  restoreDetachedSpec(ctx, 'shop', '~/specs', INDEX);
  expect(findDetachedSpec(ctx, 'shop', '~/specs', INDEX)?.removedAt).toBeNull();
  const since = readChanges(ctx.db, null, 0).at(-1)?.seq ?? 0;
  clearDetachedSpec(ctx, 'shop', '~/specs', INDEX);
  expect(findDetachedSpec(ctx, 'shop', '~/specs', INDEX)).toBeUndefined();
  expect(readChanges(ctx.db, null, since).map(({ entity, op }) => [entity, op])).toEqual([
    ['spec_folder', 'delete'],
  ]);
});

test('archive by hand, by the same stamp age uses, of a workspace, purge and merge', () => {
  const db = databaseAt();
  addSession(db, 'hand');
  addSession(db, 'aged');
  addSession(db, 'kept');
  addSession(db, 'from');
  addSession(db, 'into');
  db.prepare("UPDATE sessions SET name = 'hand' WHERE id = 'hand'").run();
  const agent = addAgent(db, 'hand', 'look');
  attach(db, 'hand', '/hand-specs');
  attach(db, 'hand', '/agent-specs', agent);
  attach(db, 'aged', '/aged-specs');
  attach(db, 'kept', '/kept-specs');
  attach(db, 'from', '/from-specs');
  attach(db, 'into', '/into-specs');
  const ctx = testContext(db);

  archiveSessionRow(ctx, 'hand');
  expect(folders(db).filter((row) => (row as { session: string }).session === 'hand')).toEqual([]);
  expect(findDetachedSpec(ctx, 'shop', '/hand-specs', INDEX)).toMatchObject({
    place: 'session',
    sessionId: 'hand',
    sessionName: 'hand',
  });
  expect(findDetachedSpec(ctx, 'shop', '/agent-specs', INDEX)).toMatchObject({
    place: 'agent',
    agentName: 'look',
  });

  archiveSessionRow(ctx, 'aged', '2026-12-23T00:00:00.000Z');
  expect(findDetachedSpec(ctx, 'shop', '/aged-specs', INDEX)?.sessionId).toBe('aged');

  db.prepare(
    "UPDATE sessions SET last_active_at = '2026-12-01T00:00:00.000Z' WHERE id = 'hand'",
  ).run();
  attach(db, 'hand', '/purged-specs');
  expect(purgeSessions(ctx, 'kept', 3)).toEqual(['hand']);
  expect(findDetachedSpec(ctx, 'shop', '/hand-specs', INDEX)?.sessionId).toBe('hand');
  expect(findDetachedSpec(ctx, 'shop', '/purged-specs', INDEX)?.sessionId).toBe('hand');
  expect(db.prepare("SELECT id FROM sessions WHERE id = 'hand'").get()).toBeUndefined();

  mergeSessions(ctx, 'from', 'into');
  expect(
    folders(db)
      .filter((row) => (row as { session: string }).session === 'into')
      .map((row) => (row as { path: string }).path)
      .toSorted(),
  ).toEqual(['/from-specs', '/into-specs']);
  expect(findDetachedSpec(ctx, 'shop', '/from-specs', INDEX)).toBeUndefined();

  archiveWorkspaceSessions(db, 'shop', AT);
  expect(folders(db)).toEqual([]);
  expect(findDetachedSpec(ctx, 'shop', '/kept-specs', INDEX)?.sessionId).toBe('kept');
  expect(findDetachedSpec(ctx, 'shop', '/from-specs', INDEX)?.sessionId).toBe('into');
});

test('a renamed run directory rewrites a detached path', () => {
  const db = databaseAt();
  const ctx = testContext(db);
  recordDetachedSpec(ctx, {
    workspace: 'shop',
    path: '/run/shop/specs',
    indexFile: INDEX,
    place: 'session',
    sessionId: 's1',
  });
  rewriteRunDirectory(db, '/run/shop', '/run/shop-web');
  expect(findDetachedSpec(ctx, 'shop', '/run/shop-web/specs', INDEX)).toBeDefined();
});

test('renaming a workspace keeps the later detached row when the new name already has the folder', () => {
  const db = databaseAt();
  addSession(db, 's1');
  const ctx = testContext(db);
  recordDetachedSpec(ctx, {
    workspace: 'shop',
    path: '/specs',
    indexFile: INDEX,
    place: 'session',
    sessionId: 's1',
    detachedAt: '2026-12-21T00:00:00.000Z',
  });
  recordDetachedSpec(ctx, {
    workspace: 'store',
    path: '/specs',
    indexFile: INDEX,
    place: 'workspace',
    detachedAt: AT,
  });
  renameWorkspaceRows(db, { from: 'shop', to: 'store' }, { from: '/nowhere', to: '/elsewhere' });
  expect(listDetachedSpecs(ctx, 'store')).toMatchObject([{ path: '/specs', place: 'workspace' }]);
  expect(listDetachedSpecs(ctx, 'shop')).toEqual([]);
});

test('merging workspaces keeps the later detached folder after the run directory rewrite', () => {
  const db = databaseAt();
  addSession(db, 'from');
  db.prepare(
    `INSERT INTO sessions (id, workspace, kind, status, interface, mode, created_at, last_active_at)
     VALUES ('into', 'store', 'temp', 'idle', 'rucher', 'server', ?, ?)`,
  ).run(AT, AT);
  const ctx = testContext(db);
  recordDetachedSpec(ctx, {
    workspace: 'shop',
    path: '/run/shop/specs',
    indexFile: INDEX,
    place: 'session',
    sessionId: 'from',
    detachedAt: '2026-12-21T00:00:00.000Z',
  });
  recordDetachedSpec(ctx, {
    workspace: 'store',
    path: '/run/store/specs',
    indexFile: INDEX,
    place: 'workspace',
    detachedAt: AT,
  });
  mergeWorkspaceRows(db, {
    names: { from: 'shop', into: 'store' },
    runDirectories: { from: '/run/shop', into: '/run/store' },
    paths: new Map(),
    repos: new Map(),
  });
  expect(listDetachedSpecs({ ...ctx, workspace: 'store' }, 'store')).toMatchObject([
    { path: '/run/store/specs', place: 'workspace', detachedAt: AT },
  ]);
});

test('rewriting a logical and a real run directory keeps the later detached row', () => {
  const db = databaseAt();
  const ctx = testContext(db);
  recordDetachedSpec(ctx, {
    workspace: 'shop',
    path: '/logical/specs',
    indexFile: INDEX,
    place: 'session',
    sessionId: 'old',
    detachedAt: '2026-12-21T00:00:00.000Z',
  });
  recordDetachedSpec(ctx, {
    workspace: 'shop',
    path: '/real/specs',
    indexFile: INDEX,
    place: 'workspace',
    detachedAt: AT,
  });
  rewriteRunDirectory(db, '/logical', '/next', '/real');
  expect(listDetachedSpecs(ctx, 'shop')).toMatchObject([
    { path: '/next/specs', place: 'workspace', detachedAt: AT },
  ]);
});
