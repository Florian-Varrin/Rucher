import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test } from 'vite-plus/test';
import { memoryTransportPair, type SessionSummary } from '@rucher/protocol';
import { createChat } from '../src/chat/store.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { createDesk } from '../src/desk/store.ts';
import TreeView from '../src/tree/Tree.vue';
import {
  archivedSessions,
  agentMeta,
  groupSessions,
  isOpen,
  mainRunTag,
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
    activity: 'idle',
    age: 'recent',
    archivedAt: null,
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
      summary('a', { activity: 'running', lastActiveAt: '2026-05-21T09:41:00.000Z' }),
      summary('b', { kind: 'temp' }),
      summary('gone', { age: 'archived' }),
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
  const rows = archivedSessions([summary('a'), summary('old', { age: 'archived' })]);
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
  expect(isOpen(saved, 'shop-docs', 'archived')).toBe(false);
  values.set('rucher.gui.tree', '[1');
  expect(readGroups(storage)).toEqual({});
});

test('the workspace is the prop, else the first one', () => {
  const tree = [
    { name: 'shop', sessions: [] },
    { name: 'shop-docs', sessions: [] },
  ];
  expect(workspaceChoice('shop-docs', tree)).toBe('shop-docs');
  expect(workspaceChoice(undefined, tree)).toBe('shop');
  expect(workspaceChoice(undefined, [])).toBe('');
});

test('the archived loader asks for the full list of the workspace and keeps the archived', async () => {
  const calls: unknown[] = [];
  const rows = await loadArchivedSessions(async (method, params) => {
    calls.push([method, params]);
    return { sessions: [summary('a'), summary('old', { age: 'archived' })] };
  }, 'shop');
  expect(calls).toEqual([['session.list', { workspace: 'shop', all: true }]]);
  expect(rows.map((item) => item.name)).toEqual(['old']);
});

function mockPlatform(): Platform {
  return {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
    editText: () => Promise.resolve(null),
    pickFile: () => Promise.resolve(null),
  };
}

test('an agent held by a review shows its review in the tree', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const sessionView = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const agent = sessionView.agents[0]!;
  Object.assign(agent, { blocked: true, blockedOn: 'held-review', awaiting: 'held-review' });
  desk.select({ session: sessionView.id, agent: null });
  const html = await renderToString(
    createSSRApp(TreeView, { desk, chat: createChat(), workspace: 'shop' }),
  );
  desk.stop();
  const row = html.slice(html.indexOf(`data-testid="tree-agent-${agent.name}"`));
  expect(row.slice(0, row.indexOf('</li>'))).toContain('→ held-review');
});

test('the main row carries the session run tag and the agent rows their second line', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const sessionView = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  Object.assign(sessionView, { harness: 'claude-code', model: 'claude-opus-4', effort: 'high' });
  Object.assign(sessionView.agents[0]!, {
    status: 'running',
    origin: 'redis-plan',
    harness: 'claude-code',
    model: 'claude-sonnet-4',
    effort: null,
  });
  desk.select({ session: sessionView.id, agent: null });
  const html = await renderToString(
    createSSRApp(TreeView, { desk, chat: createChat(), workspace: 'shop' }),
  );
  desk.stop();
  expect(html).toMatch(/data-testid="tree-main-run"[^>]*>\s*cc·opus-4·high/);
  const row = html.slice(html.indexOf(`data-testid="tree-agent-${sessionView.agents[0]!.name}"`));
  expect(row.slice(0, row.indexOf('</li>'))).toMatch(
    /data-testid="tree-meta"[^>]*>\s*cc·sonnet-4 · from redis-plan/,
  );
});

test('an agent meta line joins the run tag, the workflow step and a running agent origin', () => {
  const agent = {
    status: 'running',
    blocked: false,
    origin: 'plan',
    harness: null,
    model: 'claude-sonnet-4',
    effort: 'low',
  } as never;
  expect(agentMeta(agent, 'ship 2/5', 'claude-code')).toBe(
    'cc·sonnet-4·low · ship 2/5 · from plan',
  );
  expect(agentMeta({ ...(agent as object), status: 'review' } as never, undefined, null)).toBe(
    'sonnet-4·low',
  );
  expect(agentMeta({ status: 'review', blocked: false } as never, undefined, undefined)).toBe('');
  expect(mainRunTag(null, undefined)).toBeNull();
  expect(mainRunTag(null, { harness: 'grok-build', model: null } as never)).toBe('gb');
});
