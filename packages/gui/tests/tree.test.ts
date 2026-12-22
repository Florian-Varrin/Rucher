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
  agentMeta,
  groupSessions,
  holderMark,
  isOpen,
  mainRunTag,
  readGroups,
  sessionUnread,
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
    title: name,
    runTag: null,
    waitingCount: 0,
    can: {
      resume: true,
      takeOver: false,
      close: false,
      archive: true,
      message: false,
      compact: false,
    },
    ...patch,
  };
}

function row(
  name: string,
  age: TreeSession['age'],
  activity: TreeSession['activity'] = 'idle',
): TreeSession {
  return {
    id: name,
    name,
    title: name,
    mode: 'server',
    served: true,
    can: {
      resume: true,
      takeOver: false,
      close: false,
      archive: true,
      message: false,
      compact: false,
    },
    holder: null,
    activity,
    age,
    archivedAt: null,
    temp: false,
    lastActiveAt: null,
    view: null,
  };
}

test('sessions split by age, filtered by name substring, dormant ones counted apart', () => {
  const rows = [
    row('cache', 'recent', 'running'),
    row('Search', 'past'),
    row('catalog', 'past'),
    row('cart', 'recent'),
    row('old', 'dormant'),
  ];
  const all = groupSessions(rows, '');
  expect(all.recent.map((item) => item.name)).toEqual(['cache', 'cart']);
  expect(all.past.map((item) => item.name)).toEqual(['Search', 'catalog']);
  expect(all.dormant.map((item) => item.name)).toEqual(['old']);
  const some = groupSessions(rows, ' CA ');
  expect(some.recent.map((item) => item.name)).toEqual(['cache', 'cart']);
  expect(some.past.map((item) => item.name)).toEqual(['catalog']);
  expect(some.dormant.map((item) => item.name)).toEqual(['old']);
});

test('a pinned dormant session joins the main list instead of the dormant count', () => {
  const grouped = groupSessions([row('a', 'recent'), row('old', 'dormant')], '', 'old');
  expect(grouped.recent.map((item) => item.name)).toEqual(['a', 'old']);
  expect(grouped.dormant).toEqual([]);
});

test('treeOf carries the activity, the age, the tmp marker and the last activity', () => {
  const [workspace] = treeOf({
    snapshot: null,
    sessions: [
      summary('a', { activity: 'running', lastActiveAt: '2026-05-21T09:41:00.000Z' }),
      summary('b', { kind: 'temp', age: 'dormant' }),
    ],
  });
  expect(
    workspace!.sessions.map((item) => [item.name, item.activity, item.age, item.temp]),
  ).toEqual([
    ['a', 'running', 'recent', false],
    ['b', 'idle', 'dormant', true],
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

test('past starts folded and each group keeps its state in storage', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
  expect(isOpen(readGroups(storage), 'shop', 'recent')).toBe(true);
  expect(isOpen(readGroups(storage), 'shop', 'past')).toBe(false);
  writeGroups(storage, { 'shop/past': true, 'shop/recent': false });
  const saved = readGroups(storage);
  expect(isOpen(saved, 'shop', 'past')).toBe(true);
  expect(isOpen(saved, 'shop', 'recent')).toBe(false);
  expect(isOpen(saved, 'shop-docs', 'past')).toBe(false);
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
  };
}

test('an agent held by a review shows its review in the tree', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const sessionView = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const agent = sessionView.agents[0]!;
  Object.assign(agent, { blocked: true, blockedOn: 'held-review', actionText: '→ held-review' });
  desk.select({ session: sessionView.id, agent: null });
  const html = await renderToString(
    createSSRApp(TreeView, { desk, chat: createChat(), workspace: 'shop' }),
  );
  desk.stop();
  const row = html.slice(html.indexOf(`data-testid="tree-agent-${agent.name}"`));
  expect(row.slice(0, row.indexOf('</li>'))).toContain('→ held-review');
});

test('the session row carries its main, only agents show under it, with their name-row details', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const sessionView = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  Object.assign(sessionView, { runTag: 'cc·opus-4·high' });
  Object.assign(sessionView.agents[0]!, {
    status: 'running',
    origin: 'redis-plan',
    runTag: 'cc·sonnet-4',
    actionText: 'from redis-plan',
  });
  desk.state.contexts[`${sessionView.id}/`] = {
    tokens: 100_000,
    window: 1_000_000,
    compactSuggested: false,
  } as never;
  desk.select({ session: sessionView.id, agent: null });
  const html = await renderToString(
    createSSRApp(TreeView, { desk, chat: createChat(), workspace: 'shop' }),
  );
  desk.stop();
  const text = (fragment: string) =>
    fragment
      .replace(/<!--.*?-->/g, '')
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ');
  const main = html.slice(html.indexOf('data-testid="tree-main-details"'));
  expect(main).toMatch(/data-testid="tree-main-run"[^>]*>cc·opus-4·high/);
  expect(text(main.slice(0, main.indexOf('</div>')))).toMatch(
    /cc·opus-4·high · ctx 100k\/1\.0M \(10%\) · \S/,
  );
  expect(html).not.toContain('aria-label="Main"');
  const children = html.slice(html.indexOf('role="group"'));
  expect(children).toMatch(/^role="group"[^>]*>(<!--.*?-->)*<li[^>]*data-testid="tree-agent-/);
  const row = html.slice(html.indexOf(`data-testid="tree-agent-${sessionView.agents[0]!.name}"`));
  const details = row.slice(row.indexOf('data-testid="tree-details"'), row.indexOf('</li>'));
  expect(details).toMatch(/data-testid="tree-meta"[^>]*>cc·sonnet-4 · from redis-plan</);
  expect(text(details.slice(0, details.indexOf('</span></div>')))).toContain(
    'cc·sonnet-4 · from redis-plan',
  );
});

test('an agent meta line joins the run tag, the workflow step and a running agent origin', () => {
  const agent = {
    status: 'running',
    blocked: false,
    runTag: 'cc·sonnet-4·low',
    step: { run: 1, index: 1, of: 5, workflow: 'ship' },
    actionText: 'from plan',
  } as never;
  expect(agentMeta(agent)).toBe('cc·sonnet-4·low · ship 2/5 · from plan');
  expect(agentMeta({ ...(agent as object), status: 'review', step: null } as never)).toBe(
    'cc·sonnet-4·low',
  );
  expect(agentMeta({ status: 'review', blocked: false, runTag: null, step: null } as never)).toBe(
    '',
  );
  expect(mainRunTag(null, undefined)).toBeNull();
  expect(mainRunTag(null, { runTag: 'gb' })).toBe('gb');
  expect(mainRunTag({ runTag: 'cc' }, { runTag: 'gb' })).toBe('cc');
});

test('the tree shows recent sessions, a folded past group and a dormant counter', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const html = await renderToString(
    createSSRApp(TreeView, { desk, chat: createChat(), workspace: 'shop' }),
  );
  desk.stop();
  expect(html).toContain('data-testid="tree-session-cache"');
  expect(html).toContain('Past (3)');
  expect(html).not.toContain('data-testid="tree-session-old-search"');
  expect(html).not.toContain('data-testid="tree-session-legacy-import"');
  expect(html).toMatch(/data-testid="tree-dormant"[\s\S]*?2 dormant/);
  expect(html).not.toContain('dead-end');
  expect(html).not.toContain('archive-session-cache');
});

test('the dot carries the activity and an idle session offers Archive', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const created = await desk.createSession('shop', 'fresh');
  const html = await renderToString(
    createSSRApp(TreeView, { desk, chat: createChat(), workspace: 'shop' }),
  );
  desk.stop();
  expect(html).toContain('data-testid="archive-session-fresh"');
  expect(html).toMatch(/class="waiting dot"[^>]*title="waiting · server"/);
  expect(created.name).toBe('fresh');
});

test('the session row is unread for its main, and for its agents only while they have no row', async () => {
  const chat = createChat();
  const desk = createDesk(
    {
      id: 'web',
      connect() {
        const [client, server] = memoryTransportPair();
        serveMock(server);
        return Promise.resolve(client);
      },
      startServer: () => Promise.resolve(),
      notify: () => {},
      editText: () => Promise.resolve(null),
    } satisfies Platform,
    { attach: chat.attach },
  );
  await desk.start();
  const session = treeOf(desk.state)[0]!.sessions[0]!;
  const agent = session.view!.agents[0]!.name;
  expect(sessionUnread(session, true, (name) => name === agent)).toBe(false);
  expect(sessionUnread(session, false, (name) => name === agent)).toBe(true);
  expect(sessionUnread(session, true, (name) => name === null)).toBe(true);
  expect(sessionUnread({ view: null }, false, () => false)).toBe(false);

  const render = () => renderToString(createSSRApp(TreeView, { desk, chat }));
  const before = await render();
  expect(before).not.toContain('tree-unread');
  const key = `${session.id}/${agent}`;
  chat.seen.mark(key, { id: null, at: '2026-01-01T10:00:00.000Z' });
  chat.seen.arrived(key, '2026-01-01T10:01:00.000Z');
  const after = await render();
  expect(after.match(/data-testid="tree-unread"/g)).toHaveLength(1);
  expect(after).toMatch(new RegExp(`Agent ${agent}, [a-z]+, [a-z]+, unread`));
  const badges = (html: string) => html.match(/data-testid="tree-waiting"[^<]*/g);
  expect(badges(after)).toEqual(badges(before));
  desk.stop();
});

test('each session says where it runs, once the server tells it', () => {
  const can = (patch: Partial<TreeSession['can']>) => ({ ...row('a', 'recent').can, ...patch });
  const text = (holder: TreeSession['holder'], patch: Partial<TreeSession['can']> = {}) =>
    holderMark({ holder, can: can(patch) })?.text;
  expect(text('server')).toBe('gui');
  expect(text('terminal')).toBe('terminal');
  expect(text('none', { message: true })).toBe('detached');
  expect(text('none', { takeOver: true })).toBe('detached');
  expect(text('none')).toBeUndefined();
  expect(text(null)).toBeUndefined();
});

test('an agent row shows its kind tag, the whole kind in its tooltip and its label', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const view = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const [builtIn, custom] = view.agents;
  Object.assign(builtIn!, { kind: 'implement', abbr: 'im', status: 'running' });
  Object.assign(custom!, { kind: 'security-audit', abbr: 'sa', status: 'review' });
  desk.select({ session: view.id, agent: null });
  const html = await renderToString(createSSRApp(TreeView, { desk, chat: createChat() }));
  desk.stop();
  for (const [agent, tag] of [
    [builtIn!, 'im'],
    [custom!, 'sa'],
  ] as const) {
    expect(html).toContain(`aria-label="Agent ${agent.name}, ${agent.kind}, ${agent.status}"`);
    const row = html.slice(html.indexOf(`data-testid="tree-agent-${agent.name}"`));
    expect(row).toMatch(
      new RegExp(`^[^\\n]*?title="${agent.kind}"[^>]*data-testid="tree-kind"[^>]*>\\[${tag}\\]<`),
    );
  }
});
