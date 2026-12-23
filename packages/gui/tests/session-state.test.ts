import { createSSRApp, nextTick } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test } from 'vite-plus/test';
import { memoryTransportPair } from '@rucher/protocol';
import ChatView from '../src/chat/Chat.vue';
import { createLauncher } from '../src/launch/store.ts';
import { createReferences } from '../src/references/store.ts';
import { serveMock } from '../src/mock/server.ts';
import Palette from '../src/palette/Palette.vue';
import { foundSession, foundSessions } from '../src/palette/search.ts';
import type { Platform } from '../src/platform/index.ts';
import { runnerOf } from '../src/chat/activity.ts';
import { sessionState } from '../src/desk/status.ts';
import StatusLine from '../src/shell/StatusLine.vue';
import { treeOf } from '../src/tree/tree.ts';
import { createChat } from '../src/chat/store.ts';
import { createDesk, firstSession } from '../src/desk/store.ts';
import { createWorkspaces } from '../src/workspaces/store.ts';

function mockPlatform(): Platform {
  return {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server, undefined, 1);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
    editText: () => Promise.resolve(null),
  };
}

function named(desk: ReturnType<typeof createDesk>, name: string) {
  return desk.state.sessions.find((session) => session.name === name)!;
}

async function renderChat(desk: ReturnType<typeof createDesk>): Promise<string> {
  return renderToString(
    createSSRApp(ChatView, {
      desk,
      chat: createChat(),
      launcher: createLauncher(),
      references: createReferences(),
    }),
  );
}

test('the activity reads from the session, with its age once idle and past recent', () => {
  expect(sessionState({ activity: 'running', age: 'past' })).toBe('running');
  expect(sessionState({ activity: 'idle', age: 'recent' })).toBe('idle');
  expect(sessionState({ activity: 'idle', age: 'dormant' })).toBe('idle · dormant');
});

test('archiving a session asks the server, drops it from the lists and moves the selection', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const fresh = await desk.createSession('shop', 'fresh');
  await desk.archiveSession(fresh.id);
  expect(desk.state.sessions.some((session) => session.id === fresh.id)).toBe(false);
  expect(desk.state.selected?.session).not.toBe(fresh.id);
  await expect(desk.archiveSession(named(desk, 'cache').id)).rejects.toThrow('not idle');
  desk.stop();
});

test('the first session is a busy recent one, else a recent one, never a dormant one', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  expect(desk.state.selected?.session).toBe(named(desk, 'cache').id);
  const [dormant, past, docs, cache] = ['legacy-import', 'old-search', 'docs', 'cache'].map(
    (name) => named(desk, name),
  );
  const idle = { ...docs!, activity: 'idle' as const };
  expect(firstSession([dormant!, past!, idle])?.name).toBe('old-search');
  expect(firstSession([dormant!, idle, { ...cache!, activity: 'running' }])?.name).toBe('cache');
  expect(firstSession([dormant!])).toBeUndefined();
  desk.stop();
});

test('revealing a dormant session shows it without resuming it', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const workspaces = createWorkspaces(desk, undefined);
  await workspaces.refresh();
  const dormant = named(desk, 'legacy-import');
  workspaces.reveal({ session: dormant.id, agent: null });
  await nextTick();
  expect(desk.state.selected?.session).toBe(dormant.id);
  expect(named(desk, 'legacy-import').attachedTo).toBeNull();
  const html = await renderChat(desk);
  expect(html).toMatch(/data-testid="chat-detached"[^>]*>Dormant · <button/);
  desk.stop();
});

test('an archived session selected shows its banner and no way back', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const { sessions } = await desk.request('session.list', { all: true });
  const archived = sessions.find((session) => session.age === 'archived')!;
  desk.state.sessions.push(archived);
  desk.state.selected = { session: archived.id, agent: null };
  const html = await renderChat(desk);
  expect(html).toContain('data-testid="chat-archived"');
  expect(html).toContain('Archived: cleaned, cannot be resumed.');
  expect(html).not.toContain('data-testid="resume-session"');
  desk.stop();
});

test('the status line reads the run label, the counts, the stream and the palette key', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = treeOf(desk.state)
    .flatMap((item) => item.sessions)
    .find((item) => item.name === 'cache')!;
  session.view!.runLabel = 'claude·opus·medium';
  const render = (messagesOnly: boolean) =>
    renderToString(createSSRApp(StatusLine, { desk, session, messagesOnly }));
  const html = await render(false);
  expect(html).toMatch(/data-testid="status-run"[^>]*>claude·opus·medium</);
  expect(html).toMatch(/data-testid="status-palette"[^>]*> Ctrl\+K </);
  expect(html).not.toContain('messages only');
  expect(await render(true)).toContain('messages only');
  session.view!.contextTokens = 52_000;
  delete runnerOf(desk.state, session.id, null)!.context;
  expect(await render(false)).toMatch(/data-testid="status-context"[^>]*>ctx 52k</);
  desk.state.contexts[`${session.id}/`] = {
    tokens: 84_000,
    window: 200_000,
    autoCompact: true,
    compactSuggested: false,
  };
  expect(await render(false)).toMatch(/<span[^>]*data-testid="status-context"[^>]*>ctx 84k\/200k</);
  desk.state.contexts[`${session.id}/`]!.compactSuggested = true;
  runnerOf(desk.state, session.id, null)!.activity = 'idle';
  const amber = await renderToString(createSSRApp(StatusLine, { desk, session, canCompact: true }));
  expect(amber).toMatch(/<button[^>]*class="warn"[^>]*data-testid="status-context"/);
  desk.stop();
});

test('find results become palette rows with their age, best snippet and resumability', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const result = await desk.request('find', { question: 'legacy', all: true });
  const [row] = foundSessions(result);
  expect(row).toMatchObject({
    name: 'legacy-import',
    workspace: 'shop',
    age: 'dormant',
    snippet: 'import the legacy orders',
    resumable: true,
  });
  expect(foundSessions(await desk.request('find', { question: 'abandoned', all: true }))).toEqual(
    [],
  );
  expect(foundSession(named(desk, 'cache')).resumable).toBe(false);
  desk.stop();
});

test('the dormant palette lists the dormant sessions before any query', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const dormant = desk.state.sessions
    .filter((session) => session.age === 'dormant')
    .map((session) => foundSession(session));
  const html = await renderToString(
    createSSRApp(Palette, {
      open: true,
      actions: [{ id: 'config', label: 'Config', run: () => {} }],
      dormant,
      dormantOnly: true,
      find: async () => [],
    }),
  );
  desk.stop();
  expect(html).toContain('data-testid="palette-session-legacy-import"');
  expect(html).toContain('data-testid="palette-resume-spike-cache"');
  expect(html).toMatch(/data-testid="palette-age"[^>]*>dormant</);
  expect(html).not.toContain('data-testid="palette-config"');
});

test('a Stop button with its key shows in the working row only while the target runs', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const view = desk.state
    .snapshot!.workspaces.flatMap((item) => item.sessions)
    .find((item) => item.interface === 'rucher' && item.agents.length > 0)!;
  desk.state.selected = { session: view.id, agent: null };
  const runner = desk.state.snapshot!.runners.find(
    (item) => item.session === view.id && item.agent == null,
  )!;
  runner.activity = 'idle';
  expect(await renderChat(desk)).not.toContain('data-testid="interrupt"');
  runner.activity = 'working';
  const html = await renderChat(desk);
  expect(html).toMatch(/<button[^>]*data-testid="interrupt"[^>]*aria-keyshortcuts="Alt\+X"/);
  expect(html).not.toContain('<kbd>esc</kbd>');
  desk.stop();
});

test('the palette shows each action with its key', async () => {
  const html = await renderToString(
    createSSRApp(Palette, {
      open: true,
      actions: [
        { id: 'launch', label: 'Launch an agent', keys: 'Alt+L', run: () => {} },
        { id: 'config', label: 'Config', run: () => {} },
      ],
    }),
  );
  expect(html).toMatch(/palette-launch[\s\S]*Launch an agent[\s\S]*<kbd[^>]*>Alt\+L<\/kbd>/);
  expect(html.match(/<kbd/g)).toHaveLength(1);
});

test('a confirm action arms on the first pick and runs on the second', async () => {
  const { enterPick, pickOutcome } = await import('../src/palette/confirm.ts');
  const drop = { id: 'drop-agent', confirm: 'Confirm' };
  expect(pickOutcome(drop, null)).toEqual({ run: false, armed: 'drop-agent' });
  expect(pickOutcome(drop, 'drop-agent')).toEqual({ run: true, armed: null });
  expect(pickOutcome(drop, 'archive')).toEqual({ run: false, armed: 'drop-agent' });
  expect(pickOutcome({ id: 'config' }, null)).toEqual({ run: true, armed: null });
  const rows = [{ id: 'config' }, drop];
  expect(enterPick(rows, 'drop-agent')).toEqual(drop);
  expect(enterPick(rows, null)).toEqual(rows[0]);
});
