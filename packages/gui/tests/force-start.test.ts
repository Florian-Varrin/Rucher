// @vitest-environment happy-dom
import { createApp, h, nextTick, reactive, shallowRef } from 'vue';
import { afterEach, expect, test } from 'vite-plus/test';
import type { MethodResult, RoomView } from '@rucher/protocol';
import agentList from '@rucher/protocol/fixtures/agent.list.json' with { type: 'json' };
import snapshotFixture from '@rucher/protocol/fixtures/state.snapshot.json' with { type: 'json' };
import { createChat } from '../src/chat/store.ts';
import HeavyCommand from '../src/desk/HeavyCommand.vue';
import { createStops } from '../src/desk/resume.ts';
import AgentRow from '../src/desk/AgentRow.vue';
import JobsPanel from '../src/desk/JobsPanel.vue';
import type { Desk } from '../src/desk/store.ts';
import type { AgentView } from '../src/desk/status.ts';
import type { TreeSession } from '../src/tree/tree.ts';

type Snapshot = MethodResult<'state.snapshot'>;

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

function mount(render: () => ReturnType<typeof h>): HTMLElement {
  const element = document.createElement('div');
  document.body.append(element);
  const app = createApp({ render });
  app.mount(element);
  cleanups.push(() => {
    app.unmount();
    element.remove();
  });
  return element;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const waiting = {
  ...(agentList.response.result.agents[0] as AgentView),
  name: 'big',
  status: 'running',
  waitingForRoom: { since: '2026-01-01T13:36:00Z' },
  forceStart: { question: 'Start big now?' },
} as AgentView;

const find = (element: HTMLElement, testid: string) =>
  element.querySelector<HTMLElement>(`[data-testid="${testid}"]`);

async function press(element: HTMLElement | null): Promise<void> {
  element!.focus();
  element!.click();
  await nextTick();
  await nextTick();
}

function row() {
  const agent = shallowRef(waiting);
  let started = 0;
  const element = mount(() =>
    h(AgentRow, {
      agent: agent.value,
      mark: '',
      spins: false,
      what: 'waiting',
      waits: false,
      cause: null,
      running: true,
      context: null,
      warning: null,
      title: '',
      unread: false,
      selected: false,
      onStart: () => started++,
    }),
  );
  const own = () => element.querySelector('button.row');
  const offer = async (forceStart: AgentView['forceStart']) => {
    agent.value = { ...waiting, forceStart };
    await nextTick();
    await nextTick();
  };
  return { element, own, offer, started: () => started };
}

test('a confirmed start leaves the focus on the row', async () => {
  const { element, own, started } = row();
  await press(find(element, 'start-big'));
  await press(find(element, 'start-confirm-big'));
  expect(started()).toBe(1);
  expect(document.activeElement).toBe(own());
});

test('Escape takes the question back, and nothing around it', async () => {
  const { element, started } = row();
  let passed = 0;
  element.addEventListener('keydown', () => passed++);
  const escape = () => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  await press(find(element, 'start-big'));
  expect(escape()).toBe(true);
  await nextTick();
  await nextTick();
  expect(find(element, 'start-question-big')).toBeNull();
  expect(document.activeElement).toBe(find(element, 'start-big'));
  expect([passed, started()]).toEqual([0, 0]);
  expect(escape()).toBe(false);
  expect(passed).toBe(1);
});

test('an offer withdrawn during the question gives the row the focus and asks nothing later', async () => {
  const { element, own, offer } = row();
  await press(find(element, 'start-big'));
  expect(find(element, 'start-question-big')).not.toBeNull();
  await offer(undefined);
  expect(document.activeElement).toBe(own());
  await offer(waiting.forceStart);
  expect(find(element, 'start-question-big')).toBeNull();
  expect(find(element, 'start-big')).not.toBeNull();
});

test('a start under way offers no second one until what follows is read', async () => {
  const snapshot = structuredClone(snapshotFixture.response.result) as Snapshot;
  const view = snapshot.workspaces[0]!.sessions[0]!;
  view.agents = [waiting] as typeof view.agents;
  view.jobs = [];
  const asked: string[] = [];
  let answer!: () => void;
  let read!: () => void;
  const desk = {
    state: { connection: 'open', stops: { agents: [], resuming: [] }, sessions: [] },
    stops: {
      startNow: ({ agent }: { agent: string }) => {
        asked.push(agent);
        return new Promise<string[]>((resolve) => (answer = () => resolve([])));
      },
    },
    refresh: () => new Promise<void>((resolve) => (read = resolve)),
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
  const session = { id: view.id, view, pending: [], entries: [] } as unknown as TreeSession;
  const element = mount(() => h(JobsPanel, { desk, chat: createChat(), session }));

  await press(find(element, 'start-big'));
  await press(find(element, 'start-confirm-big'));
  expect(asked).toEqual(['big']);
  expect(find(element, 'start-big')).toBeNull();
  answer();
  await settle();
  expect(find(element, 'start-big')).toBeNull();
  read();
  await settle();
  // Still offered by what was read, as after a refusal.
  expect(find(element, 'start-big')).not.toBeNull();
});

test('only a waiting command offers a start, sent once it is confirmed', async () => {
  const room = snapshotFixture.response.result.room as RoomView;
  const [running, held] = room.commands;
  const starting = shallowRef(false);
  const told = shallowRef<string | null>(null);
  let started = 0;
  const element = mount(() =>
    h('div', [
      h(HeavyCommand, { command: running!, now: 0 }),
      h(HeavyCommand, {
        command: held!,
        now: 0,
        told: told.value,
        starting: starting.value,
        onStart: () => {
          started++;
          starting.value = true;
        },
      }),
    ]),
  );
  expect(find(element, `start-${running!.id}`)).toBeNull();
  await press(find(element, `start-${held!.id}`));
  expect(started).toBe(0);
  expect(find(element, `start-question-${held!.id}`)!.textContent).toBe(held!.forceStart!.question);
  const answers = [...find(element, `command-${held!.id}`)!.querySelectorAll('button')];
  expect(answers.map((one) => one.textContent!.trim())).toEqual(['Start now', 'Keep waiting']);
  await press(find(element, `start-confirm-${held!.id}`));
  expect(started).toBe(1);
  expect(find(element, `start-${held!.id}`)).toBeNull();
  expect(document.activeElement).toBe(find(element, `command-${held!.id}`));
  told.value = 'started without room';
  await nextTick();
  expect(find(element, 'command-told')!.textContent).toBe('started without room');
});

test('a focused command listed apart that goes leaves the focus in the panel', async () => {
  const snapshot = reactive(structuredClone(snapshotFixture.response.result) as Snapshot);
  const view = snapshot.workspaces[0]!.sessions[0]!;
  view.agents = [waiting] as typeof view.agents;
  view.jobs = [];
  const held = snapshot.room!.commands[1]!;
  held.session = { id: view.id, name: null };
  snapshot.room!.commands = [held];
  const desk = {
    state: { connection: 'open', stops: { agents: [], resuming: [] }, sessions: [] },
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
  const session = { id: view.id, view, pending: [], entries: [] } as unknown as TreeSession;
  const element = mount(() => h(JobsPanel, { desk, chat: createChat(), session }));

  await press(find(element, `start-${held.id}`));
  expect(find(element, 'commands')!.contains(document.activeElement)).toBe(true);
  snapshot.room!.commands = [];
  await nextTick();
  await nextTick();
  expect(find(element, 'commands')).toBeNull();
  expect(find(element, 'jobs')!.contains(document.activeElement)).toBe(true);
});

test('a forced command says its warning, or why it did not start', async () => {
  const answered = (answer: object) =>
    createStops({} as never, (() => Promise.resolve(answer)) as never).startCommand('a');
  expect(await answered({ started: true, warning: 'may overheat' })).toEqual(['may overheat']);
  expect(await answered({ started: false, reason: 'an emergency' })).toEqual([
    'the command did not start: an emergency',
  ]);
});
