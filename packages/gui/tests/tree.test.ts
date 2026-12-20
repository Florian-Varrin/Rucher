import { expect, test } from 'vite-plus/test';
import type { SessionSummary } from '@rucher/protocol';
import {
  archivedSessions,
  groupSessions,
  isOpen,
  loadArchivedSessions,
  readGroups,
  timeLabel,
  treeOf,
  type TreeSession,
  workspaceChoice,
  writeGroups,
} from '../src/tree/tree.ts';

function summary(name: string, patch: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: `id-${name}-0000`,
    name,
    workspace: 'shop',
    kind: 'active',
    status: 'idle',
    interface: 'rucher',
    mode: 'server',
    harness: 'claude-code',
    model: null,
    attachedTo: null,
    ...patch,
  };
}

function row(name: string, status: TreeSession['status']): TreeSession {
  return {
    id: name,
    name,
    title: name,
    served: true,
    attached: null,
    status,
    temp: false,
    lastActiveAt: null,
    view: null,
  };
}

test('sessions split into running and idle, filtered by name substring', () => {
  const rows = [row('cache', 'running'), row('Search', 'idle'), row('catalog', 'idle')];
  const all = groupSessions(rows, '');
  expect(all.running.map((item) => item.name)).toEqual(['cache']);
  expect(all.idle.map((item) => item.name)).toEqual(['Search', 'catalog']);
  const some = groupSessions(rows, ' CA ');
  expect(some.running.map((item) => item.name)).toEqual(['cache']);
  expect(some.idle.map((item) => item.name)).toEqual(['catalog']);
});

test('treeOf carries the status, the tmp marker and the last activity', () => {
  const [workspace] = treeOf({
    snapshot: null,
    sessions: [
      summary('a', { status: 'running', lastActiveAt: '2026-05-21T09:41:00.000Z' }),
      summary('b', { kind: 'temp' }),
      summary('gone', { status: 'archived' }),
    ],
  });
  expect(workspace!.sessions.map((item) => [item.name, item.status, item.temp])).toEqual([
    ['a', 'running', false],
    ['b', 'idle', true],
  ]);
  expect(workspace!.sessions[0]!.lastActiveAt).toBe('2026-05-21T09:41:00.000Z');
});

test('the time is HH:MM today and DD.MM otherwise', () => {
  const now = new Date(2026, 4, 21, 15, 0);
  expect(timeLabel(new Date(2026, 4, 21, 9, 5).toISOString(), now)).toBe('09:05');
  expect(timeLabel(new Date(2026, 4, 3, 9, 5).toISOString(), now)).toBe('03.05');
  expect(timeLabel(null, now)).toBe('');
  expect(timeLabel('nope', now)).toBe('');
});

test('only archived sessions of a full list become archived rows', () => {
  const rows = archivedSessions([summary('a'), summary('old', { status: 'archived' })]);
  expect(rows.map((item) => [item.name, item.status])).toEqual([['old', 'archived']]);
});

test('archived starts collapsed and each group keeps its state in storage', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
  expect(isOpen(readGroups(storage), 'shop', 'running')).toBe(true);
  expect(isOpen(readGroups(storage), 'shop', 'archived')).toBe(false);
  writeGroups(storage, { 'shop/archived': true, 'shop/idle': false });
  const saved = readGroups(storage);
  expect(isOpen(saved, 'shop', 'archived')).toBe(true);
  expect(isOpen(saved, 'shop', 'idle')).toBe(false);
  expect(isOpen(saved, 'craft', 'archived')).toBe(false);
  values.set('rucher.gui.tree', '[1');
  expect(readGroups(storage)).toEqual({});
});

test('the workspace is the prop, else the first one', () => {
  const tree = [
    { name: 'shop', sessions: [] },
    { name: 'craft', sessions: [] },
  ];
  expect(workspaceChoice('craft', tree)).toBe('craft');
  expect(workspaceChoice(undefined, tree)).toBe('shop');
  expect(workspaceChoice(undefined, [])).toBe('');
});

test('the archived loader asks for the full list of the workspace and keeps the archived', async () => {
  const calls: unknown[] = [];
  const rows = await loadArchivedSessions(async (method, params) => {
    calls.push([method, params]);
    return { sessions: [summary('a'), summary('old', { status: 'archived' })] };
  }, 'shop');
  expect(calls).toEqual([['session.list', { workspace: 'shop', all: true }]]);
  expect(rows.map((item) => item.name)).toEqual(['old']);
});
