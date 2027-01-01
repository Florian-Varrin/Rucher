import { createSSRApp, ref } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test, vi } from 'vite-plus/test';
import { memoryTransportPair, type SessionSummary } from '@rucher/protocol';
import { createChat } from '../src/chat/store.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { createDesk, type SessionRun } from '../src/desk/store.ts';
import { followChoices, withRun } from '../src/tree/session-choices.ts';
import { actionCall, offered } from '../src/shell/actions.ts';
import { type CommandHost, COMMANDS } from '../src/shell/commands.ts';
import TreeView from '../src/tree/Tree.vue';
import {
  groupSessions,
  holderMark,
  isOpen,
  rowState,
  readGroups,
  sessionActions,
  sessionNews,
  timeLabel,
  treeOf,
  waitingIn,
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
    pinned: false,
    lastActiveAt: null,
    waiting: 0,
    pending: [],
    entries: [],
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

test('pinned sessions come first, the others keep their order', () => {
  const rows = [row('a', 'recent'), row('b', 'recent'), row('c', 'recent')];
  rows[2]!.pinned = true;
  expect(groupSessions(rows, '').recent.map((item) => item.name)).toEqual(['c', 'a', 'b']);
});

test('a selected dormant session joins the main list instead of the dormant count', () => {
  const grouped = groupSessions([row('a', 'recent'), row('old', 'dormant')], '', 'old');
  expect(grouped.recent.map((item) => item.name)).toEqual(['a', 'old']);
  expect(grouped.dormant).toEqual([]);
});

test('a session the status view leaves out takes the waiting list read for it', () => {
  const [workspace] = treeOf({
    snapshot: null,
    sessions: [summary('a', { waitingCount: 1 })],
    unviewed: { 'id-a-0000': [{ id: 'permission:p1' } as never] },
  });
  expect(workspace!.sessions[0]!.pending).toEqual([{ id: 'permission:p1' }]);
  expect(workspace!.sessions[0]!.waiting).toBe(1);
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

test('the time is an age for a day, then the weekday, then the date', () => {
  const now = new Date(2026, 4, 21, 15, 0);
  const at = (day: number, hour: number, minute: number, second = 0) =>
    timeLabel(new Date(2026, 4, day, hour, minute, second).toISOString(), now);
  expect(at(21, 14, 59, 30)).toBe('now');
  expect(at(21, 14, 58)).toBe('2 min');
  expect(at(21, 12, 0)).toBe('3 h');
  expect(at(20, 16, 0)).toBe('23 h');
  expect(at(18, 9, 0)).toBe('Mon');
  expect(at(14, 16, 0)).toBe('May 14');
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
  };
}

test('the tree lists sessions only, each with its state and no button but its actions', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const html = await renderToString(
    createSSRApp(TreeView, { desk, chat: createChat(), workspace: 'shop' }),
  );
  desk.stop();
  expect(html).not.toContain('tree-agent-');
  expect(html).toMatch(/data-testid="tree-waiting"[^>]*>\d+ waiting</);
  const list = html.slice(html.indexOf('role="tree"'));
  expect((list.match(/<button/g) ?? []).length).toBe(
    (list.match(/data-testid="tree-more-/g) ?? []).length,
  );
});

test('a row says what waits first, and the filters keep the waiting or the running ones', () => {
  const state = (patch: Partial<TreeSession>) => rowState({ ...row('a', 'recent'), ...patch });
  expect(state({ waiting: 2, activity: 'running' })).toEqual({
    text: '2 waiting',
    tone: 'waiting',
  });
  expect(state({ activity: 'running' })).toEqual({ text: 'running', tone: 'running' });
  expect(state({ view: { turn: 'failed' } as never })).toEqual({
    text: 'turn failed',
    tone: 'waiting',
  });
  expect(state({ waiting: 2, view: { turn: 'failed' } as never })).toEqual({
    text: '2 waiting · turn failed',
    tone: 'waiting',
  });
  expect(state({})).toEqual({ text: 'idle', tone: 'idle' });
  const working = { ...row('busy', 'recent'), waiting: 1, view: { running: [{}] } as never };
  expect(groupSessions([working], '', null, 'running').recent).toEqual([working]);
  const sessions = [
    { ...row('asks', 'recent'), waiting: 1 },
    row('runs', 'past', 'running'),
    row('rests', 'recent'),
    row('gone', 'dormant'),
  ];
  const names = (show: 'waiting' | 'running') => {
    const groups = groupSessions(sessions, '', 'rests', show);
    return [...groups.recent, ...groups.past, ...groups.dormant].map((item) => item.name);
  };
  expect(names('waiting')).toEqual(['asks']);
  expect(names('running')).toEqual(['runs']);
});

test('the tree shows recent sessions, a folded past group and a dormant counter', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const html = await renderToString(
    createSSRApp(TreeView, { desk, chat: createChat(), workspace: 'shop' }),
  );
  desk.stop();
  expect(html).toContain('data-testid="tree-session-cache"');
  expect(html).toMatch(/>Past<\/span><span[^>]*>3</);
  expect(html).not.toContain('data-testid="tree-session-old-search"');
  expect(html).not.toContain('data-testid="tree-session-legacy-import"');
  expect(html).toMatch(/data-testid="tree-dormant"[\s\S]*?2 dormant/);
  expect(html).not.toContain('dead-end');
  expect(html).not.toContain('archive-session-cache');
});

test('the dot carries the activity', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const created = await desk.createSession('shop', 'fresh');
  const html = await renderToString(
    createSSRApp(TreeView, { desk, chat: createChat(), workspace: 'shop' }),
  );
  desk.stop();
  expect(html).toMatch(/class="waiting dot"[^>]*title="waiting · server"/);
  expect(created.name).toBe('fresh');
});

test('a temporary session, named or not, is selected and marked tmp', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  for (const name of ['', 'spike']) {
    const created = await desk.createSession('shop', name, true);
    expect(created).toMatchObject({ name: name || null, kind: 'temp' });
    expect(desk.state.selected).toEqual({ session: created.id, agent: null });
    const html = await renderToString(
      createSSRApp(TreeView, { desk, chat: createChat(), workspace: 'shop' }),
    );
    const label = name || created.id.slice(0, 8);
    expect(html).toMatch(
      new RegExp(
        `aria-selected="true"[^>]*data-testid="tree-session-${label}"(?:(?!</li>)[\\s\\S])*data-testid="tree-tmp"`,
      ),
    );
  }
  await expect(desk.createSession('shop', '')).rejects.toThrow('An active session needs a name');
  desk.stop();
});

test('a session is created on what was picked, and a harness with no terminal keeps Detach', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const choices = await desk.request('session.choices', { workspace: 'shop' });
  expect(choices.harness).toBe('claude-code');
  const created = await desk.createSession('shop', 'other', false, { harness: 'grok-build' });
  expect(created).toMatchObject({ harness: 'grok-build', runLabel: 'grok' });
  expect(sessionActions(created.can)).toContain('detach');
  expect(created.can.detach).toBe(false);
  desk.stop();
});

test('after a switch of harness, the model and effort it does not take are dropped', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const run = ref<SessionRun>({ model: 'sonnet', effort: 'low' });
  const { choices, pending } = followChoices(desk, () => 'shop', run);
  expect(pending.value).toBe(true);
  await vi.waitFor(() => expect(pending.value).toBe(false));
  expect(run.value).toEqual({ model: 'sonnet', effort: 'low' });

  run.value = withRun(run.value, { harness: 'grok-build' });
  expect(pending.value).toBe(true);
  await vi.waitFor(() => expect(pending.value).toBe(false));
  expect(run.value).toEqual({ harness: 'grok-build' });
  expect(choices.value?.efforts).toEqual(['high']);
  desk.stop();
});

test('compaction offers a focus only where the harness keeps one', () => {
  const compact = COMMANDS.filter((command) => command.id === 'session-compact');
  const offeredTo = (compactTakesFocus: boolean) =>
    offered(compact, { canCompact: true, compactTakesFocus } as CommandHost);
  const call = (takes: boolean) =>
    actionCall('/session:compact the cart', offeredTo(takes), {
      canCompact: true,
    } as CommandHost);
  expect(call(true)).toMatchObject({ type: 'run', args: 'the cart' });
  expect(call(false)).toEqual({ type: 'notice', text: '/session:compact takes no argument.' });
});

test('the session row is unread for its main and for its agents', async () => {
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
    } satisfies Platform,
    { attach: chat.attach },
  );
  await desk.start();
  const session = treeOf(desk.state)[0]!.sessions[0]!;
  const agent = session.view!.agents[0]!.name;
  expect(
    sessionNews(
      session,
      (name) => (name === agent ? 't' : undefined),
      undefined,
      (name) => name === agent,
    ).agents,
  ).toEqual([agent]);
  expect(
    sessionNews(
      session,
      (name) => (name === null ? 't' : undefined),
      undefined,
      (name) => name === null,
    ).own,
  ).toBe(true);
  expect(
    sessionNews(
      { view: null },
      () => undefined,
      undefined,
      () => false,
    ),
  ).toEqual({
    own: false,
    agents: [],
  });

  const render = () => renderToString(createSSRApp(TreeView, { desk, chat }));
  const before = await render();
  expect(before).not.toContain('tree-unread');
  const key = `${session.id}/${agent}`;
  const openedAt = new Date(Date.now() + 60_000).toISOString();
  const arrivedAt = new Date(Date.now() + 120_000).toISOString();
  chat.seen.mark(key, { id: null, at: openedAt });
  chat.seen.arrived(key, arrivedAt);
  const after = await render();
  expect(after.match(/data-testid="tree-unread"/g)).toHaveLength(1);
  expect(after).toMatch(/aria-label="Session [^"]*, unread"/);
  expect(after).toContain(`title="New in ${agent}"`);
  const clearedAt = new Date(Date.now() + 180_000).toISOString();
  chat.seen.openSession(session.id, clearedAt);
  const opened = await render();
  expect(opened).not.toContain('tree-unread');
  expect(chat.seen.unread(key)).toBe(true);
  expect(
    sessionNews(
      session,
      (name) => (name === agent ? arrivedAt : undefined),
      clearedAt,
      (name) => name === agent,
    ),
  ).toEqual({ own: false, agents: [] });
  const laterAt = new Date(Date.now() + 240_000).toISOString();
  chat.seen.arrived(key, laterAt);
  const again = await render();
  expect(again.match(/data-testid="tree-unread"/g)).toHaveLength(1);
  expect(again).toContain(`title="New in ${agent}"`);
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

test('a held session offers Detach, which an older server does not', () => {
  const can = { resume: false, takeOver: false, close: false, archive: true };
  const held = { ...can, message: true, compact: false, rename: true };
  expect(sessionActions({ ...held, detach: true })).toEqual(['rename', 'detach', 'archive']);
  expect(sessionActions(held)).toEqual(['rename', 'archive']);
  expect(sessionActions({ ...held, detach: false, detachBlocked: 'no terminal' })).toEqual([
    'rename',
    'detach',
    'archive',
  ]);
});

test('what waits in a session is unknown until it was read, and empty once the session is gone', () => {
  const snapshot = { workspaces: [] } as never;
  const sessions = [summary('a', { waitingCount: 1 }), summary('b')];
  const before = { snapshot, sessions: [], unviewed: {}, sessionsRead: false };
  expect(waitingIn(before, 'id-a-0000')).toBeUndefined();

  const unread = { snapshot, sessions, unviewed: {}, sessionsRead: true };
  expect(waitingIn(unread, 'id-a-0000')).toBeUndefined();
  expect(waitingIn(unread, 'id-b-0000')).toEqual([]);
  expect(waitingIn(unread, 'id-gone-0000')).toEqual([]);

  const item = { id: 'permission:p1' } as never;
  expect(waitingIn({ ...unread, unviewed: { 'id-a-0000': [item] } }, 'id-a-0000')).toEqual([item]);
});
