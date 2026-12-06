import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { expect, test } from 'vite-plus/test';
import {
  Carnet,
  type Change,
  createWorkspace,
  MEMORY_DB,
  moveSession,
  openCarnetStore,
  openDatabase,
} from '../src/index.ts';
import { createCarnetServer } from '../src/mcp/index.ts';
import { renameWorkspaceRows } from '../src/workspace-rows.ts';
import { makeCarnet, makeClock, SESSION, tempDirectory, workspaceAt } from './helpers.ts';

const OTHER = '7d1e0f42-5b6a-4c3d-9e8f-0a1b2c3d4e5f';

function shop(db: DatabaseSync, name: string): Carnet {
  const root = tempDirectory(`${name}-`);
  return new Carnet(db, workspaceAt(root, name, [join(root, 'api')]), { now: makeClock() });
}

const brief = (change: Change) => [change.entity, change.op, change.id];

test("one agent_done with findings gives contiguous seqs: the findings, the agent's update, its finished event", async () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.agents.start(SESSION, { name: 'auth', task: 't', kind: 'implement' });
  const report = join(root, 'auth-check.md');
  writeFileSync(report, '# r\n');
  carnet.agents.finish(SESSION, 'auth', { reportPath: report, hasQuestions: false });
  const check = carnet.agents.start(SESSION, {
    name: 'auth-check',
    task: 't',
    kind: 'review',
    target: 'auth',
  });
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd: root,
    ppid: 1,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);

  const before = carnet.changes.lastSeq();
  const result = await client.callTool({
    name: 'agent_done',
    arguments: {
      name: 'auth-check',
      report_path: report,
      findings: [
        { severity: 'blocking', text: 'Broken' },
        { severity: 'suggestion', text: 'Rename' },
      ],
    },
  });
  expect(result.isError).not.toBe(true);

  const changes = carnet.changes.since(before);
  expect(changes.map((change) => change.seq)).toEqual(
    changes.map((_, index) => before + index + 1),
  );
  expect(changes.every((change) => change.workspace === 'test-workspace')).toBe(true);
  expect(changes.every((change) => change.session === SESSION)).toBe(true);
  const id = String(check.id);
  expect(changes.map(brief)).toEqual(
    expect.arrayContaining([
      ['finding', 'insert', `${id}:1`],
      ['finding', 'insert', `${id}:2`],
      ['agent', 'update', id],
    ]),
  );
  const finished = changes.find(
    (change) => change.entity === 'event' && change.payload?.type === 'finished',
  );
  expect(finished).toMatchObject({ op: 'insert' });
  expect(changes.filter((change) => change.entity === 'agent').at(-1)?.payload).toEqual({
    status: 'review',
  });
});

test('a read leaves the feed still', () => {
  const { carnet } = makeCarnet();
  carnet.sessions.upsertFromHook({ session_id: SESSION, source: 'startup' });
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  const seq = carnet.changes.lastSeq();
  carnet.agents.list(SESSION);
  carnet.status.view({ session: SESSION });
  carnet.events.read(SESSION);
  expect(carnet.changes.lastSeq()).toBe(seq);
  expect(carnet.changes.since(seq)).toEqual([]);
});

test('a merge files the moved agents and events under the session they joined', () => {
  const db = openDatabase(MEMORY_DB);
  const carnet = shop(db, 'shop');
  carnet.sessions.create({ id: SESSION, kind: 'active', name: 'shop-auth', cwd: '/shop' });
  carnet.sessions.create({ id: OTHER, kind: 'temp', cwd: '/shop' });
  carnet.agents.start(OTHER, { name: 'login', task: 't', kind: 'plan' });
  carnet.events.log(OTHER, { type: 'answered', agent: 'login' });
  const seq = carnet.changes.lastSeq();
  carnet.sessions.merge(OTHER, SESSION);
  const changes = carnet.changes.since(seq);
  expect(changes.every((change) => change.workspace === 'shop')).toBe(true);
  expect(
    changes.filter((change) => change.entity === 'agent' || change.entity === 'event'),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ entity: 'agent', op: 'update', session: SESSION }),
      expect.objectContaining({ entity: 'event', op: 'update', session: SESSION }),
    ]),
  );
  expect(changes).toContainEqual(
    expect.objectContaining({ entity: 'session', op: 'update', id: OTHER }),
  );
});

test('a moved session shows in the feed of the workspace it joined', () => {
  const db = openDatabase(MEMORY_DB);
  const source = shop(db, 'shop-mobile');
  const target = shop(db, 'shop');
  source.sessions.create({ id: SESSION, kind: 'active', name: 'shop-auth', cwd: '/shop' });
  const before = target.changes.lastSeq();
  moveSession(source, SESSION, 'shop');
  expect(target.changes.since(before)).toEqual([
    expect.objectContaining({ entity: 'session', op: 'update', id: SESSION, workspace: 'shop' }),
  ]);
});

test('a purge reports every deleted row under the purged workspace', () => {
  const db = openDatabase(MEMORY_DB);
  const carnet = shop(db, 'shop');
  carnet.sessions.create({ id: OTHER, kind: 'temp', cwd: '/shop' });
  carnet.table.set(OTHER, { text: 'Old work' });
  db.prepare("UPDATE sessions SET last_active_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(
    OTHER,
  );
  const seq = carnet.changes.lastSeq();
  expect(carnet.sessions.purge(SESSION, 3)).toEqual([OTHER]);
  const changes = carnet.changes.since(seq);
  expect(changes.map(brief)).toEqual([
    ['table', 'delete', OTHER],
    ['session', 'delete', OTHER],
  ]);
  expect(changes.every((change) => change.workspace === 'shop')).toBe(true);
});

test('a workspace rename files its sessions and notes under the new name', () => {
  const db = openDatabase(MEMORY_DB);
  const carnet = shop(db, 'shop');
  carnet.sessions.create({ id: SESSION, kind: 'active', name: 'shop-auth', cwd: '/shop' });
  carnet.notes.add({ kind: 'learning', text: 'Carts expire', session: SESSION });
  const seq = carnet.changes.lastSeq();
  renameWorkspaceRows(db, { from: 'shop', to: 'store' }, { from: '/nowhere', to: '/elsewhere' });
  const changes = shop(db, 'store').changes.since(seq);
  expect(changes.map((change) => change.entity).sort()).toEqual(['note', 'session']);
  expect(changes.every((change) => change.workspace === 'store')).toBe(true);
});

test('note repos and citations are updates of their note; a deleted note reports once', () => {
  const db = openDatabase(MEMORY_DB);
  const carnet = shop(db, 'shop');
  carnet.sessions.create({ id: SESSION, kind: 'active', name: 'shop-auth', cwd: '/shop' });
  const seq = carnet.changes.lastSeq();
  const { note } = carnet.notes.add({
    kind: 'learning',
    text: 'Carts expire',
    session: SESSION,
    repos: ['api'],
  });
  carnet.notes.cite(note.id, { why: 'Used it', session: SESSION });
  const id = String(note.id);
  expect(carnet.changes.since(seq).map(brief)).toEqual(
    expect.arrayContaining([
      ['note', 'insert', id],
      ['note', 'update', id],
    ]),
  );
  const added = carnet.changes.lastSeq();
  db.prepare('DELETE FROM notes WHERE id = ?').run(note.id);
  expect(carnet.changes.since(added).map(brief)).toEqual([['note', 'delete', id]]);
});

test('the purge drops rows older than the retention and keeps young ones', () => {
  const { carnet } = makeCarnet();
  carnet.sessions.upsertFromHook({ session_id: SESSION, source: 'startup' });
  const old = carnet.now().getTime() - 8 * 24 * 60 * 60 * 1000;
  carnet.db
    .prepare(
      "INSERT INTO changes (at, workspace, entity, id, op) VALUES (?, 'test-workspace', 'session', 'x', 'update')",
    )
    .run(new Date(old).toISOString());
  const kept = carnet.db.prepare('SELECT COUNT(*) AS n FROM changes').get() as { n: number };
  expect(carnet.changes.purge()).toBe(1);
  expect((carnet.db.prepare('SELECT COUNT(*) AS n FROM changes').get() as { n: number }).n).toBe(
    kept.n - 1,
  );
});

test('a Carnet reads its workspace; the store reads every workspace in seq order', () => {
  const env = {
    RUCHER_HOME: tempDirectory('rucher-home-'),
    CLAUDE_CONFIG_DIR: tempDirectory('claude-config-'),
  };
  createWorkspace('alpha', { env });
  createWorkspace('beta', { env });
  const store = openCarnetStore({ env, now: makeClock() });
  const alpha = store.workspace('alpha');
  const beta = store.workspace('beta');
  alpha.sessions.upsertFromHook({ session_id: SESSION, source: 'startup' });
  beta.sessions.upsertFromHook({ session_id: OTHER, source: 'startup' });
  expect(new Set(alpha.changes.since(0).map((change) => change.workspace))).toEqual(
    new Set(['alpha']),
  );
  expect(alpha.changes.lastSeq()).toBeLessThan(beta.changes.lastSeq());
  const all = store.changesSince(0);
  expect(new Set(all.map((change) => change.workspace))).toEqual(new Set(['alpha', 'beta']));
  expect(all.map((change) => change.seq)).toEqual(
    all.map((change) => change.seq).toSorted((a, b) => a - b),
  );
  expect(store.changesSince(0, 1)).toHaveLength(1);
  store.close();
});
