// @vitest-environment happy-dom
import { createApp, h, nextTick, shallowRef } from 'vue';
import { afterEach, expect, test } from 'vite-plus/test';
import type { JobView, MethodResult } from '@rucher/protocol';
import agentList from '@rucher/protocol/fixtures/agent.list.json' with { type: 'json' };
import snapshotFixture from '@rucher/protocol/fixtures/state.snapshot.json' with { type: 'json' };
import { createChat, threadKey } from '../src/chat/store.ts';
import { emptyJobDone } from '../src/desk/job-done.ts';
import JobsPanel from '../src/desk/JobsPanel.vue';
import type { AgentView } from '../src/desk/status.ts';
import type { Desk } from '../src/desk/store.ts';
import type { TreeSession } from '../src/tree/tree.ts';

type Snapshot = MethodResult<'state.snapshot'>;

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

const agent = {
  ...(agentList.response.result.agents[0] as AgentView),
  name: 'big',
  status: 'running',
} as AgentView;

const done = (name: string) => ({ name, abbr: 'im' });

function panel(running: string[], finished: string[], unread: string[] = [], viewing?: string) {
  const snapshot = structuredClone(snapshotFixture.response.result) as Snapshot;
  const view = snapshot.workspaces[0]!.sessions[0]!;
  const desk = {
    state: {
      connection: 'open',
      stops: { agents: [], resuming: [] },
      sessions: [],
      jobDone: emptyJobDone(),
    },
  } as unknown as Desk;
  const applies = { session: null, repos: [], reports: {}, held: {}, pending: {} };
  Object.assign(desk.state, {
    early: {},
    activities: {},
    contexts: {},
    compactions: {},
    applies,
    snapshot,
  });

  const sessionOf = (running: string[], finished: string[], id = view.id) => {
    const job: JobView = { ...view.jobs[0]!, agents: running, finished: finished.map(done) };
    delete job.steps;
    const agents = running.map((name) => ({ ...agent, id: name, name }));
    return {
      id,
      view: { ...view, id, agents, jobs: [job] },
      pending: [],
      entries: [],
    } as unknown as TreeSession;
  };
  const session = shallowRef(sessionOf(running, finished));
  const opened: string[] = [];
  const chat = createChat();
  chat.seen.unread = (key) =>
    unread.some((name) => key === threadKey({ session: view.id, agent: name }));
  const element = document.createElement('div');
  document.body.append(element);
  const app = createApp({
    render: () =>
      h(JobsPanel, {
        desk,
        chat,
        viewing,
        session: session.value,
        onAgent: (name: string) => opened.push(name),
      }),
  });
  app.mount(element);
  cleanups.push(() => {
    app.unmount();
    element.remove();
  });

  const find = (testid: string) => element.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
  return {
    find,
    opened,
    fold: () => find('finished-fold'),
    rows: () =>
      [...element.querySelectorAll('[data-testid^="finished-"] button')].map((button) =>
        button.getAttribute('aria-label'),
      ),
    show: async (running: string[], finished: string[], id?: string) => {
      session.value = sessionOf(running, finished, id);
      await nextTick();
    },
    click: async (target: HTMLElement | null) => {
      target!.click();
      await nextTick();
    },
    press: async (key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      document.activeElement!.dispatchEvent(event);
      await nextTick();
    },
  };
}

test('finished agents fold into one closed line, the others keep their row', () => {
  const { find, fold, rows } = panel(['big'], ['redis', 'headers']);
  expect(fold()!.textContent).toContain('2 finished');
  expect(fold()!.getAttribute('aria-expanded')).toBe('false');
  expect(rows()).toEqual([]);
  expect(find('agent-big')).not.toBeNull();
});

test('opened, a finished agent is reached from its row', async () => {
  const { find, fold, rows, click, opened } = panel([], ['redis', 'headers']);
  await click(fold());
  expect(rows()).toEqual(['Agent redis, finished', 'Agent headers, finished']);
  await click(find('finished-redis')!.querySelector('button'));
  expect(opened).toEqual(['redis']);
  await click(fold());
  expect(rows()).toEqual([]);
});

test('what was opened stays open while agents finish and go back to work', async () => {
  const { find, fold, rows, click, show } = panel(['big'], ['redis']);
  await click(fold());
  await show([], ['redis', 'big']);
  expect(fold()!.textContent).toContain('2 finished');
  expect(rows()).toEqual(['Agent redis, finished', 'Agent big, finished']);
  await show(['redis'], ['big']);
  expect(find('agent-redis')).not.toBeNull();
  expect(rows()).toEqual(['Agent big, finished']);
  await show(['redis', 'big'], []);
  expect(fold()).toBeNull();
});

test('a closed line stays closed when an agent finishes', async () => {
  const { fold, rows, show } = panel(['big'], []);
  expect(fold()).toBeNull();
  await show([], ['big']);
  expect(fold()!.textContent).toContain('1 finished');
  expect(rows()).toEqual([]);
});

test('each session opens its own line', async () => {
  const { fold, click, show } = panel([], ['redis']);
  await click(fold());
  await show([], ['redis'], 'other');
  expect(fold()!.getAttribute('aria-expanded')).toBe('false');
});

test('the keyboard reaches the line, opens and closes it, and walks into its rows', async () => {
  const { find, fold, press } = panel(['big'], ['redis']);
  find('agent-big')!.querySelector('button')!.focus();
  await press('ArrowDown');
  expect(document.activeElement).toBe(fold());
  await press('ArrowRight');
  await press('ArrowRight');
  expect(fold()!.getAttribute('aria-expanded')).toBe('true');
  await press('ArrowDown');
  expect(document.activeElement).toBe(find('finished-redis')!.querySelector('button'));
  await press('ArrowUp');
  await press('ArrowLeft');
  expect(fold()!.getAttribute('aria-expanded')).toBe('false');
});

const button = (item: HTMLElement | null) => item!.querySelector('button');

test('the focus stays on a finished row when an older agent is listed above it', async () => {
  const { find, fold, click, show } = panel([], ['headers']);
  await click(fold());
  button(find('finished-headers'))!.focus();
  const focused = document.activeElement;
  await show([], ['redis', 'headers']);
  expect(document.activeElement).toBe(focused);
  expect(focused).toBe(button(find('finished-headers')));
});

test('a focused agent that finishes leaves the focus on its finished row, else on the line', async () => {
  const { find, fold, click, show } = panel(['big', 'redis'], ['headers']);
  button(find('agent-big'))!.focus();
  await show(['redis'], ['big', 'headers']);
  expect(document.activeElement).toBe(fold());
  await click(fold());
  button(find('agent-redis'))!.focus();
  await show([], ['big', 'headers', 'redis']);
  expect(document.activeElement).toBe(button(find('finished-redis')));
});

test('a focused finished row that goes back to work leaves the focus on its live row', async () => {
  const { find, fold, click, show } = panel([], ['redis']);
  await click(fold());
  button(find('finished-redis'))!.focus();
  await show(['redis'], []);
  expect(document.activeElement).toBe(button(find('agent-redis')));
});

test('an unread finished agent shows on the closed line, then on its row', async () => {
  const { find, fold, click } = panel([], ['redis', 'headers'], ['redis']);
  expect(find('fold-unread')).not.toBeNull();
  expect(find('fold-unread')!.getAttribute('title')).toBe('New in redis');
  expect(fold()!.getAttribute('aria-label')).toBe('2 finished, unread');
  await click(fold());
  expect(find('fold-unread')).toBeNull();
  expect(button(find('finished-redis'))!.getAttribute('aria-label')).toContain(', unread');
  expect(find('finished-headers')!.querySelector('[data-testid="agent-unread"]')).toBeNull();
});

test('a thread shared with a working agent is not marked on the finished one', async () => {
  const { fold } = panel(['redis'], ['redis'], ['redis'], 'redis');
  expect(fold()!.getAttribute('aria-label')).toBe('1 finished');
  expect(fold()!.classList.contains('selected')).toBe(false);
});

test('the closed line is marked while a finished agent is read, and stays closed', async () => {
  const { fold, click } = panel([], ['redis'], [], 'redis');
  expect(fold()!.classList.contains('selected')).toBe(true);
  expect(fold()!.getAttribute('aria-expanded')).toBe('false');
  await click(fold());
  expect(fold()!.classList.contains('selected')).toBe(false);
});
