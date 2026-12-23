import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  archiveSession,
  Carnet,
  DEFAULT_PURGE_DAYS,
  handleSessionStart,
  MEMORY_DB,
  openDatabase,
  purgeDays,
} from '../src/index.ts';
import { tempDirectory, workspaceAt } from './helpers.ts';

const DAY = 24 * 60 * 60 * 1000;

function clockedCarnet() {
  const root = tempDirectory();
  const workspace = workspaceAt(root, 'shop', [join(root, 'api')]);
  let time = Date.parse('2026-10-20T09:00:00.000Z');
  const db = openDatabase(MEMORY_DB);
  const carnet = new Carnet(db, workspace, { now: () => new Date(time) });
  return {
    carnet,
    db,
    root,
    advance: (milliseconds: number) => {
      time += milliseconds;
    },
  };
}

function ids(carnet: Carnet): string[] {
  return carnet.sessions
    .list({ includeTemp: true, includeArchived: true })
    .map((session) => session.id)
    .sort();
}

test('purges idle empty temporary and dropped sessions, keeps the rest', () => {
  const { carnet, advance } = clockedCarnet();
  carnet.sessions.ensure('empty-temporary');
  carnet.sessions.ensure('temporary-with-agent');
  carnet.agents.start('temporary-with-agent', { name: 'banner', task: 't', kind: 'plan' });
  carnet.sessions.ensure('temporary-with-event');
  carnet.events.log('temporary-with-event', { type: 'tested' });
  carnet.sessions.ensure('empty-dropped');
  carnet.table.set('empty-dropped', { text: 'leftover' });
  carnet.sessions.drop('empty-dropped');
  carnet.sessions.ensure('dropped-with-history');
  carnet.agents.start('dropped-with-history', { name: 'old', task: 't', kind: 'plan' });
  carnet.sessions.drop('dropped-with-history');
  carnet.sessions.ensure('named');
  carnet.sessions.name('named', 'shop-auth');
  carnet.sessions.ensure('current');

  advance(DEFAULT_PURGE_DAYS * DAY + 1);
  carnet.sessions.ensure('fresh');
  const purged = carnet.sessions.purge('current', DEFAULT_PURGE_DAYS);

  expect(purged.sort()).toEqual(['empty-dropped', 'empty-temporary']);
  expect(ids(carnet)).toEqual([
    'current',
    'dropped-with-history',
    'fresh',
    'named',
    'temporary-with-agent',
    'temporary-with-event',
  ]);
  expect(carnet.table.get('empty-dropped')).toBeUndefined();
});

function named(carnet: Carnet, id: string): void {
  carnet.sessions.ensure(id);
  carnet.sessions.name(id, `shop-${id}`);
}

// Each day is one more active day of the workspace.
function age(carnet: Carnet, advance: (milliseconds: number) => void): void {
  for (let day = 0; day < 61; day++) {
    advance(DAY);
    carnet.events.log('current', { type: 'session.resumed' });
  }
  carnet.sessions.sweepAged();
}

test('a named session archived by age is never purged, one archived by hand and a temp one are', () => {
  const { carnet, advance } = clockedCarnet();
  carnet.sessions.ensure('current');
  named(carnet, 'aged');
  named(carnet, 'aged-then-hand');
  age(carnet, advance);
  named(carnet, 'hand');
  carnet.sessions.ensure('temporary');
  carnet.sessions.drop('temporary');
  for (const id of ['hand', 'aged-then-hand']) archiveSession(carnet, id);
  expect(carnet.sessions.require('aged').archivedAt).not.toBeNull();

  advance(DEFAULT_PURGE_DAYS * DAY + 1);
  expect(carnet.sessions.purge('current', DEFAULT_PURGE_DAYS).sort()).toEqual([
    'aged-then-hand',
    'hand',
    'temporary',
  ]);
  expect(ids(carnet)).toEqual(['aged', 'current']);
});

test('an earlier archive by hand does not expose a session that age archives later', () => {
  const { carnet, db, advance } = clockedCarnet();
  carnet.sessions.ensure('current');
  named(carnet, 'reopened');
  archiveSession(carnet, 'reopened');
  db.prepare("UPDATE sessions SET archived_at = NULL WHERE id = 'reopened'").run();
  age(carnet, advance);
  expect(carnet.sessions.require('reopened').archivedAt).not.toBeNull();
  advance(DEFAULT_PURGE_DAYS * DAY + 1);
  expect(carnet.sessions.purge('current', DEFAULT_PURGE_DAYS)).toEqual([]);
});

test('an aged session does not inherit the archive by hand of one merged into it', () => {
  const { carnet, advance } = clockedCarnet();
  carnet.sessions.ensure('current');
  named(carnet, 'aged');
  age(carnet, advance);
  named(carnet, 'hand');
  archiveSession(carnet, 'hand');
  carnet.sessions.merge('hand', 'aged');
  advance(DEFAULT_PURGE_DAYS * DAY + 1);
  expect(carnet.sessions.purge('current', DEFAULT_PURGE_DAYS)).toEqual(['hand']);
});

function fork(carnet: Carnet, parent: string, child: string): void {
  carnet.sessions.ensure(parent);
  carnet.sessions.ensure(child);
  carnet.sessions.setParent(child, parent);
}

test('a purged parent leaves its kept child without a parent', () => {
  const { carnet, advance } = clockedCarnet();
  fork(carnet, 'parent', 'child');
  carnet.events.log('child', { type: 'tested' });
  advance(DEFAULT_PURGE_DAYS * DAY + 1);

  expect(carnet.sessions.purge('current', DEFAULT_PURGE_DAYS)).toEqual(['parent']);
  expect(ids(carnet)).toEqual(['child']);
  expect(carnet.sessions.get('child')?.parentId).toBeNull();
});

test('a parent and its child are purged together', () => {
  const { carnet, advance } = clockedCarnet();
  fork(carnet, 'parent', 'child');
  advance(DEFAULT_PURGE_DAYS * DAY + 1);

  expect(carnet.sessions.purge('current', DEFAULT_PURGE_DAYS).sort()).toEqual(['child', 'parent']);
  expect(ids(carnet)).toEqual([]);
});

test('the session start hook goes on past a purged parent: other purges and context', () => {
  const { carnet, db, root, advance } = clockedCarnet();
  fork(carnet, 'parent', 'resumed');
  carnet.events.log('resumed', { type: 'tested' });
  carnet.agentLines.add('resumed', '2026-10-20T09:00:00.000Z', [{ agent: 'old', text: 'line' }]);
  db.prepare("UPDATE changes SET at = '2000-01-01T00:00:00.000Z'").run();
  advance(10 * DAY);

  const result = handleSessionStart(
    carnet,
    { session_id: 'resumed', cwd: root, source: 'resume' },
    {},
  );

  expect(ids(carnet)).toEqual(['resumed']);
  expect(carnet.agentLines.list('resumed')).toEqual([]);
  expect(db.prepare("SELECT 1 FROM changes WHERE at < '2001'").all()).toEqual([]);
  expect(result.additionalContext).toBeTruthy();
});

test('sessions idle for exactly the delay are kept', () => {
  const { carnet, advance } = clockedCarnet();
  carnet.sessions.ensure('boundary');
  advance(2 * DAY);
  expect(carnet.sessions.purge('current', 2)).toEqual([]);
  advance(1);
  expect(carnet.sessions.purge('current', 2)).toEqual(['boundary']);
});

test('purge days come from the environment, invalid values fall back to the default', () => {
  expect(purgeDays(undefined)).toBe(DEFAULT_PURGE_DAYS);
  expect(purgeDays('7')).toBe(7);
  expect(purgeDays('0.5')).toBe(0.5);
  for (const invalid of ['0', '-2', 'soon', ''])
    expect(purgeDays(invalid)).toBe(DEFAULT_PURGE_DAYS);
});

test('the session start hook purges, never the session it records', () => {
  const { carnet, root, advance } = clockedCarnet();
  carnet.sessions.ensure('old');
  carnet.sessions.ensure('resumed');
  advance(10 * DAY);
  handleSessionStart(carnet, { session_id: 'resumed', cwd: root, source: 'resume' }, {});
  expect(ids(carnet)).toEqual(['resumed']);

  carnet.sessions.ensure('recent');
  advance(DAY);
  handleSessionStart(carnet, { session_id: 'new', cwd: root }, { RUCHER_PURGE_DAYS: '0.5' });
  expect(ids(carnet)).toEqual(['new']);
});
