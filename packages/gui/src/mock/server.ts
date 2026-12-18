import {
  type ChatTarget,
  encodeLine,
  ERROR_CODES,
  failure,
  type MethodName,
  type MethodResult,
  notification,
  parseLine,
  PROTOCOL_VERSION,
  success,
  type Transport,
} from '@rucher/protocol';
import agentList from '@rucher/protocol/fixtures/agent.list.json' with { type: 'json' };
import chatHistory from '@rucher/protocol/fixtures/chat.history.json' with { type: 'json' };
import configShow from '@rucher/protocol/fixtures/config.show.json' with { type: 'json' };
import serverStatus from '@rucher/protocol/fixtures/server.status.json' with { type: 'json' };
import sessionList from '@rucher/protocol/fixtures/session.list.json' with { type: 'json' };
import snapshot from '@rucher/protocol/fixtures/state.snapshot.json' with { type: 'json' };
import workspaceList from '@rucher/protocol/fixtures/workspace.list.json' with { type: 'json' };

type Snapshot = MethodResult<'state.snapshot'>;
type AgentView = Snapshot['workspaces'][number]['sessions'][number]['agents'][number];

// The fixtures' running agent, in the served session, so its thread can be followed.
const RUNNING_AGENT = agentList.response.result.agents.find(
  (agent) => agent.status === 'running',
) as AgentView;

const CANNED: Partial<Record<MethodName, unknown>> = {
  'chat.history': chatHistory.response.result,
  'config.show': configShow.response.result,
  'server.status': serverStatus.response.result,
  'session.list': sessionList.response.result,
  'workspace.list': workspaceList.response.result,
};

type Played = [method: string, params: Record<string, unknown>];

// One scripted turn of a runner: reasoning, a read, a failing command, then the reply in deltas.
function turn(from: Record<string, string>, text: string, n: number): Played[] {
  const id = `mock-${n}`;
  const reply = `Mocked reply to: ${text}`;
  return [
    ['chat.reasoning', { ...from, messageId: id, text: 'Read the cache first.', durationMs: 2400 }],
    [
      'chat.tool',
      {
        ...from,
        id: `${id}-t1`,
        name: 'Read',
        input: { file_path: 'src/cache.ts' },
        status: 'started',
      },
    ],
    ['chat.tool', { ...from, id: `${id}-t1`, name: 'Read', input: null, status: 'done' }],
    [
      'chat.tool',
      { ...from, id: `${id}-t2`, name: 'Bash', input: { command: 'pnpm test' }, status: 'started' },
    ],
    [
      'chat.tool',
      {
        ...from,
        id: `${id}-t2`,
        name: 'Bash',
        input: null,
        status: 'failed',
        output: '2 tests failed',
      },
    ],
    ...reply
      .split(/(?<= )/)
      .map((word): Played => ['chat.delta', { ...from, messageId: `${id}-r`, text: word }]),
    ['chat.message', { ...from, messageId: `${id}-r`, role: 'assistant', text: reply }],
  ];
}

// A server answering from the protocol's fixtures, in the page: states without a real server.
// It plays resolving a permission and a scripted turn of the main, so the GUI can be clicked.
export function serveMock(
  transport: Transport,
  state: Snapshot = withAgent(structuredClone(snapshot.response.result) as Snapshot),
  stepMs = 150,
): void {
  const emit = (method: string, params: Record<string, unknown>) =>
    transport.send(encodeLine(notification(method, params)));
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let turns = 0;

  // The pupitre follows Carnet through the feed: a session change makes it read the state again.
  function changed(session: string): void {
    state.seq += 1;
    const change = {
      seq: state.seq,
      at: new Date().toISOString(),
      workspace: 'shop',
      session,
      entity: 'session',
      id: session,
      op: 'update',
      payload: null,
    };
    emit('changes', { changes: [change] });
  }

  function setTurn(session: string, turn: 'working' | null): void {
    const runner = state.runners.find((item) => item.session === session);
    if (runner) runner.activity = turn === 'working' ? 'working' : 'idle';
    for (const workspace of state.workspaces) {
      for (const view of workspace.sessions) if (view.id === session) view.turn = turn;
    }
    emit('turn.changed', { session, turn });
    changed(session);
  }

  function setAgentActivity(session: string, agent: string, activity: 'working' | 'idle'): void {
    const runner = state.runners.find((item) => item.session === session && item.agent === agent);
    if (runner) runner.activity = activity;
    emit('agent.status', { session, agent, activity, since: new Date().toISOString() });
  }

  function play(session: string, agent: string | null, text: string): void {
    if (agent) setAgentActivity(session, agent, 'working');
    else setTurn(session, 'working');
    const steps = turn(agent ? { session, agent } : { session }, text, ++turns);
    steps.forEach(([method, params], index) => {
      const timer = setTimeout(
        () => {
          timers.delete(timer);
          emit(method, params);
          if (index < steps.length - 1) return;
          if (agent) setAgentActivity(session, agent, 'idle');
          else setTurn(session, null);
        },
        stepMs * (index + 1),
      );
      timers.add(timer);
    });
  }

  // Lines queued for the main go with the human's next message to it.
  let queued = [`agent ${RUNNING_AGENT.name} launched by the human (gui) · implement · cold`];
  function toMain(session: string, text: string): void {
    if (queued.length > 0) {
      emit('main.context', { session, lines: queued, via: 'prompt', at: new Date().toISOString() });
      queued = [];
    }
    play(session, null, text);
  }

  function handle(method: string, params: Record<string, unknown>): unknown {
    switch (method) {
      case 'initialize':
        return { protocolVersion: PROTOCOL_VERSION, server: { name: 'rucher', version: 'mock' } };
      case 'state.snapshot':
        return state;
      case 'state.subscribe':
        return { seq: state.seq, resync: false };
      case 'permission.resolve': {
        const runner = state.runners.find((item) =>
          item.permissions.some((permission) => permission.id === params.id),
        );
        if (!runner) return { resolved: false };
        runner.permissions = runner.permissions.filter((permission) => permission.id !== params.id);
        runner.activity = 'working';
        queueMicrotask(() =>
          emit('permission.resolved', {
            session: runner.session,
            id: params.id,
            decision: params.decision,
          }),
        );
        return { resolved: true };
      }
      case 'chat.send': {
        const session = String(params.session);
        const text = String(params.text);
        const target = params.target as ChatTarget;
        queueMicrotask(() => {
          if (target.to === 'agent') return play(session, target.name, text);
          toMain(session, text);
          if (target.to === 'all') play(session, RUNNING_AGENT.name, text);
        });
        return { accepted: true };
      }
      case 'chat.history':
        return params.agent === undefined ? CANNED['chat.history'] : { messages: [] };
      case 'chat.interrupt': {
        const running = timers.size > 0;
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
        const target = params.target as ChatTarget;
        const session = String(params.session);
        if (running) {
          queueMicrotask(() =>
            target.to === 'agent'
              ? setAgentActivity(session, target.name, 'idle')
              : setTurn(session, null),
          );
        }
        return { interrupted: running };
      }
    }
    if (method in CANNED) return CANNED[method as MethodName];
    throw new Error(`${method} is not mocked`);
  }

  transport.onLine((line) => {
    const message = parseLine(line);
    if (message.kind !== 'request') return;
    const { id, method, params } = message.message;
    try {
      transport.send(
        encodeLine(success(id, handle(method, (params ?? {}) as Record<string, unknown>))),
      );
    } catch (error) {
      transport.send(
        encodeLine(
          failure(id, { code: ERROR_CODES.NOT_SUPPORTED, message: (error as Error).message }),
        ),
      );
    }
  });
}

function withAgent(state: Snapshot): Snapshot {
  const view = state.workspaces[0]!.sessions[0]!;
  view.agents.push(RUNNING_AGENT);
  view.running.push(RUNNING_AGENT);
  state.runners.push({
    session: view.id,
    agent: RUNNING_AGENT.name,
    harness: 'claude-code',
    activity: 'idle',
    permissions: [],
  });
  return state;
}
