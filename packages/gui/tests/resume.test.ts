import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test } from 'vite-plus/test';
import { memoryTransportPair, type MethodResult } from '@rucher/protocol';
import agentList from '@rucher/protocol/fixtures/agent.list.json' with { type: 'json' };
import snapshotFixture from '@rucher/protocol/fixtures/state.snapshot.json' with { type: 'json' };
import { createChat } from '../src/chat/store.ts';
import JobsPanel from '../src/desk/JobsPanel.vue';
import AgentThread from '../src/modal/AgentThread.vue';
import { createModal } from '../src/modal/store.ts';
import StatusLine from '../src/shell/StatusLine.vue';
import { createStops, resumeTimeout, type StopsState } from '../src/desk/resume.ts';
import { createDesk } from '../src/desk/store.ts';
import { serveMock } from '../src/mock/server.ts';
import { groupSessions, treeOf } from '../src/tree/tree.ts';
import { createWorkspaces } from '../src/workspaces/store.ts';

type Snapshot = MethodResult<'state.snapshot'>;
type AgentView = Snapshot['workspaces'][number]['sessions'][number]['agents'][number];

const CAUSE = 'machine shut down at 13:36';

function down(name: string, id: number, from: AgentView): AgentView {
  return {
    ...structuredClone(from),
    id,
    name,
    status: 'running',
    state: 'down',
    stopped: { cause: CAUSE, since: '2026-01-01T13:36:00Z' },
    doing: 'working',
  };
}

async function deskWith(names: string[], others: Partial<AgentView>[] = []) {
  const state = structuredClone(snapshotFixture.response.result) as Snapshot;
  const view = state.workspaces[0]!.sessions[0]!;
  const from = agentList.response.result.agents.find(
    (agent) => agent.status === 'running',
  ) as AgentView;
  view.agents = [
    ...names.map((name, index) => down(name, 100 + index, from)),
    ...others.map((other, index) => ({
      ...down(`other-${index}`, 200 + index, from),
      stopped: undefined,
      ...other,
    })),
  ] as AgentView[];
  view.jobs = [];
  view.running = [];
  view.waiting = [];
  view.blocked = [];
  const desk = createDesk({
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server, state);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
  });
  await desk.start();
  expect([desk.state.connection, desk.state.error]).toEqual(['open', null]);
  const render = () => {
    const session = treeOf(desk.state)
      .flatMap((workspace) => workspace.sessions)
      .find((item) => item.id === view.id)!;
    return renderToString(createSSRApp(JobsPanel, { desk, chat: createChat(), session }));
  };
  const session = () =>
    treeOf(desk.state)
      .flatMap((workspace) => workspace.sessions)
      .find((item) => item.id === view.id)!;
  return { desk, view, render, session };
}

function rowOf(html: string, name: string): string {
  const row = html.slice(html.indexOf(`data-testid="agent-${name}"`));
  return row.slice(0, row.indexOf('</li>'));
}

test('one stopped agent says so with its cause, and one line offers to resume it', async () => {
  const { desk, render } = await deskWith(['solo']);
  const html = await render();
  desk.stop();
  const row = rowOf(html, 'solo');
  expect(row).toMatch(/data-testid="agent-what"[^>]*>down</);
  expect(row).toMatch(new RegExp(`data-testid="cause-solo"[^>]*>${CAUSE}<`));
  expect(row).toContain(`, down: ${CAUSE}`);
  expect(row).not.toContain('⏳');
  expect(row).not.toContain('working');
  expect(html).toContain('1 agent stopped. Resume it?');
  expect(html).toContain('Waiting on you');
});

test('five stopped agents are one line, and resuming two leaves three', async () => {
  const { desk, render } = await deskWith(['a', 'b', 'c', 'd', 'e']);
  const before = await render();
  expect(before).toContain('5 agents stopped. Resume all?');
  expect(before.match(/data-testid="stopped-line"/g)).toHaveLength(1);
  const [first, second] = desk.state.stops.agents;
  expect(await desk.stops.resume(first)).toEqual([]);
  expect(await desk.stops.resume(second)).toEqual([]);
  await desk.refresh();
  const after = await render();
  expect(after).toContain('3 agents stopped. Resume all?');
  await desk.stops.resume();
  await desk.refresh();
  const none = await render();
  desk.stop();
  expect(none).not.toContain('data-testid="stopped"');
});

test('each state shows as it is, and only the agents down are offered', async () => {
  const { desk, render } = await deskWith(
    ['gone'],
    [
      { status: 'running', state: 'working', doing: 'planning' },
      { status: 'review', state: 'waiting', doing: 'triage' },
      {
        status: 'running',
        state: 'paused',
        stopped: { cause: 'paused by you', since: '2026-01-01T00:00:00Z' },
      },
    ],
  );
  const html = await render();
  desk.stop();
  expect(rowOf(html, 'other-0')).toMatch(/data-testid="agent-what"[^>]*>planning</);
  expect(rowOf(html, 'other-0')).not.toContain('data-testid="cause-');
  expect(rowOf(html, 'other-1')).toMatch(/data-testid="agent-what"[^>]*>triage</);
  expect(rowOf(html, 'other-2')).toMatch(/data-testid="agent-what"[^>]*>paused</);
  expect(rowOf(html, 'other-2')).toContain('paused by you');
  expect(rowOf(html, 'gone')).toMatch(/data-testid="agent-what"[^>]*>down</);
  expect(html).toContain('1 agent stopped. Resume it?');
});

test('an agent that waits for room says so and can be started by hand', async () => {
  const question = 'Start other-0 now? It waits for room (level 3): the room is full.';
  const waiting = {
    state: 'working',
    doing: 'waiting for room (level 3)',
    waitingForRoom: { since: '2026-01-01T13:36:00Z' },
  } as const;
  const { desk, render } = await deskWith([], [{ ...waiting, forceStart: { question } }, waiting]);
  const html = await render();
  desk.stop();
  expect(rowOf(html, 'other-0')).toContain('waiting for room (level 3)');
  expect(rowOf(html, 'other-0')).toContain('data-testid="start-other-0"');
  expect(rowOf(html, 'other-1')).not.toContain('data-testid="start-');
});

test('the bottom bar says nothing of the machine', async () => {
  const { desk, session } = await deskWith(['gone']);
  const bar = () => renderToString(createSSRApp(StatusLine, { desk, session: session() }));
  desk.state.snapshot!.machine = {
    text: 'agents frozen · sensor-a 66 °C, limit 60',
    warning: 'add sensor-a to machine.ignoredSensors',
  };
  const html = await bar();
  desk.stop();
  expect(html).toContain('data-testid="status-line"');
  expect(html).not.toContain('sensor-a');
});

test('Later hides the line until another agent stops', async () => {
  const { desk, view, render } = await deskWith(['a', 'b']);
  desk.stops.putOff();
  expect(await render()).not.toContain('data-testid="stopped"');
  await desk.refresh();
  expect(await render()).not.toContain('data-testid="stopped"');
  view.agents.push(down('c', 300, view.agents[0]!));
  await desk.refresh();
  const html = await render();
  desk.stop();
  expect(html).toContain('3 agents stopped. Resume all?');
});

test('Later leaves out an agent being resumed, so a failed resume is offered again', async () => {
  const { desk, render } = await deskWith(['a']);
  desk.state.stops.resuming.push(`${desk.state.stops.agents[0]!.session}/a`);
  desk.stops.putOff();
  desk.state.stops.resuming.pop();
  const html = await render();
  desk.stop();
  expect(html).toContain('1 agent stopped. Resume it?');
});

test('a forced start tells the warning, or why it did not start', async () => {
  const state: StopsState = { agents: [], leftOut: [], resuming: [], later: [] };
  const answer = (item: object) =>
    createStops(state, (async () => ({
      agents: [{ session: 's', agent: 'a', ...item }],
    })) as never).startNow({ session: 's', agent: 'a' });
  expect(await answer({ started: true })).toEqual([]);
  expect(await answer({ started: true, warning: 'no room' })).toEqual(['no room']);
  expect(await answer({ started: false, reason: 'too hot' })).toEqual(['a did not start: too hot']);
});

test('an agent that waits for room is not told as one that failed to resume', async () => {
  const state: StopsState = {
    agents: [{ session: 's', agent: 'a' }],
    leftOut: [],
    resuming: [],
    later: [],
  };
  const reason = 'waiting for room: the room is full';
  const agents = [{ session: 's', agent: 'a', started: false, waiting: true, reason }];
  const stops = createStops(state, (async () => ({ agents })) as never);
  expect(await stops.resume()).toEqual([`a: ${reason}`]);
});

test('a line that only reports a resume under way is not counted as waiting', async () => {
  const { desk, render } = await deskWith(['a']);
  const offered = await render();
  desk.state.stops.resuming.push(`${desk.state.stops.agents[0]!.session}/a`);
  const resuming = await render();
  desk.stop();
  const count = (html: string) =>
    Number(/data-testid="waiting-count"[^>]*>(\d+)</.exec(html)?.[1] ?? 0);
  expect(resuming).toContain('Resuming 1 agent…');
  expect(count(resuming)).toBe(count(offered) - 1);
});

test('the panel title and the workspace tab count the offer alike', async () => {
  const { desk, session } = await deskWith(['a', 'b']);
  const workspaces = createWorkspaces(desk, undefined);
  const { view } = session();
  view!.pending = [];
  view!.entries = [];
  view!.waitingCount = 0;
  const workspace = treeOf(desk.state).find((item) =>
    item.sessions.some((entry) => entry.id === view!.id),
  )!;
  for (const other of workspace.sessions) other.waiting = 0;
  const counts = async () => {
    const html = await renderToString(
      createSSRApp(JobsPanel, {
        desk,
        chat: createChat(),
        session: { ...session(), pending: [], entries: [] },
      }),
    );
    return {
      panel: Number(/data-testid="waiting-count"[^>]*>(\d+)</.exec(html)?.[1] ?? 0),
      tab: workspaces.badge(workspace.name!),
    };
  };
  const offered = await counts();
  desk.stops.putOff();
  const putOff = await counts();
  desk.stop();
  expect(offered).toEqual({ panel: 1, tab: 1 });
  expect(putOff).toEqual({ panel: 0, tab: 0 });
});

test('the status line does not count a down agent as running', async () => {
  const { desk, session } = await deskWith(['gone'], [{ status: 'running', state: 'working' }]);
  const { view, ...rest } = session();
  const running = view!.agents.filter((agent) => ['gone', 'other-0'].includes(agent.name));
  const both = { ...rest, view: { ...view!, running } };
  const html = await renderToString(createSSRApp(StatusLine, { desk, session: both }));
  desk.stop();
  expect(running).toHaveLength(2);
  expect(html).toContain('1 running ·');
});

test('the Running filter leaves out a session whose only agent is down', async () => {
  const { desk, session } = await deskWith(['gone']);
  const { view, ...rest } = session();
  const running = view!.agents.filter((agent) => agent.name === 'gone');
  const only = { ...rest, activity: 'idle' as const, view: { ...view!, running } };
  const groups = groupSessions([only], '', null, 'running');
  desk.stop();
  expect(running).toHaveLength(1);
  expect([...groups.recent, ...groups.past]).toEqual([]);
});

test('an agent being resumed keeps its row, marked and not asked twice', async () => {
  const { desk, render } = await deskWith(['a', 'b']);
  const [first] = desk.state.stops.agents;
  const resumed = desk.stops.resume(first);
  await desk.refresh();
  expect(await desk.stops.resume(first)).toEqual([]);
  expect(desk.state.stops.agents.map((item) => item.agent)).toEqual(['a', 'b']);
  expect(desk.state.stops.resuming).toHaveLength(1);
  expect(await render()).toContain('1 agent stopped. Resume it?');
  await resumed;
  desk.stop();
  expect(desk.state.stops.agents.map((item) => item.agent)).toEqual(['b']);
  expect(desk.state.stops.resuming).toEqual([]);
});

test('the thread of a down agent says so with its cause', async () => {
  const { desk, session } = await deskWith(['gone']);
  const html = await renderToString(
    createSSRApp(AgentThread, {
      desk,
      chat: createChat(),
      modal: createModal(),
      session: session(),
      name: 'gone',
    }),
  );
  desk.stop();
  expect(html).toContain(`down: ${CAUSE}`);
  expect(html).not.toContain('· running');
});

test('the time given to resume grows with the agents, two at a time', () => {
  expect([1, 2, 5].map(resumeTimeout)).toEqual([90_000, 90_000, 210_000]);
});

function pending(id: string, agent: string | null, who: 'owner' | 'human') {
  return {
    id,
    type: 'blocked' as const,
    author: 'server' as const,
    agent,
    job: null,
    title: 'Stopped',
    text: 'Stopped',
    note: null,
    options: [],
    freeText: null,
    detail: null,
    expected: { who, why: 'stopped' },
    at: '2026-01-01T13:36:00Z',
  };
}

test('a stopped agent something waits on is not offered a second time', async () => {
  const { desk, view, render } = await deskWith(['kept', 'mine', 'lead', 'free']);
  view.pending = [pending('agent:100', 'kept', 'owner'), pending('agent:101', 'mine', 'human')];
  view.pending.push(pending('lead:7', null, 'human'));
  const [job] = (snapshotFixture.response.result as Snapshot).workspaces[0]!.sessions[0]!.jobs;
  view.jobs = [{ ...job!, id: 7, agents: [], leader: { name: 'lead', state: 'stopped' } }];
  await desk.refresh();
  const offered = desk.state.stops.agents.map((item) => item.agent);
  view.jobs = [];
  const html = await render();
  expect(offered).toEqual(['free']);
  expect(html).toContain('1 agent stopped. Resume it?');

  const asked: unknown[] = [];
  const stops = createStops(
    desk.state.stops,
    (method, params) => {
      asked.push(params);
      return desk.request(method, params);
    },
    () => desk.state.snapshot,
  );
  await stops.resume();
  desk.stop();
  expect(asked).toContainEqual({ session: view.id, agents: ['free'] });
  expect(asked).not.toContainEqual({});
});
