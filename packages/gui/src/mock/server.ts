import {
  type ChatImage,
  type ChatTarget,
  encodeLine,
  ERROR_CODES,
  failure,
  type MethodName,
  type MethodResult,
  notification,
  parseLine,
  imageRange,
  renumberImages,
  shownMessage,
  PROTOCOL_VERSION,
  type RoomView,
  RucherError,
  success,
  type SpecFolderView,
  type SpecHolder,
  type Transport,
  type SendTiming,
} from '@rucher/protocol';
import { numbersOf } from '../chat/marks.ts';
import agentList from '@rucher/protocol/fixtures/agent.list.json' with { type: 'json' };
import chatCommands from '@rucher/protocol/fixtures/chat.commands.json' with { type: 'json' };
import chatHistory from '@rucher/protocol/fixtures/chat.history.json' with { type: 'json' };
import commandStart from '@rucher/protocol/fixtures/command.start.json' with { type: 'json' };
import agentCreate from '@rucher/protocol/fixtures/agent.create.json' with { type: 'json' };
import kindsList from '@rucher/protocol/fixtures/kinds.list.json' with { type: 'json' };
import launchSuggest from '@rucher/protocol/fixtures/launch.suggest.json' with { type: 'json' };
import presetsList from '@rucher/protocol/fixtures/presets.list.json' with { type: 'json' };
import refList from '@rucher/protocol/fixtures/ref.list.json' with { type: 'json' };
import serverStatus from '@rucher/protocol/fixtures/server.status.json' with { type: 'json' };
import sessionChoicesFixture from '@rucher/protocol/fixtures/session.choices.json' with { type: 'json' };
import sessionCreate from '@rucher/protocol/fixtures/session.create.json' with { type: 'json' };
import sessionList from '@rucher/protocol/fixtures/session.list.json' with { type: 'json' };
import snapshot from '@rucher/protocol/fixtures/state.snapshot.json' with { type: 'json' };
import workspaceList from '@rucher/protocol/fixtures/workspace.list.json' with { type: 'json' };
import { DESTINATION_APPLIES, PROPOSAL_DESTINATION, withDestinations } from './destinations.ts';
import { mockGestures, NOT_HANDLED } from './gestures.ts';
import { createSettingsMock } from './settings.ts';
import { mockLiveJob } from './live-job.ts';
import { mockRooms } from './room.ts';
import { entriesOf, withPending } from './pending.ts';
import { longConversation, pageHistory, withActions, mockCall } from './history.ts';

type Snapshot = MethodResult<'state.snapshot'>;
type Reference = MethodResult<'ref.list'>['references'][number];
type Session = MethodResult<'session.list'>['sessions'][number];
type Suggestion = MethodResult<'launch.suggest'>;
type AgentView = Snapshot['workspaces'][number]['sessions'][number]['agents'][number];
// The fixtures' running agent, in the served session, so its thread can be followed.
const RUNNING_AGENT = agentList.response.result.agents.find(
  (agent) => agent.status === 'running',
) as AgentView;

const DOCS_WORKSPACE = {
  name: 'shop-docs',
  runDirectory: '/home/dev/.local/share/rucher/workspaces/shop-docs',
  repos: ['shop-docs'],
};
const DOCS_SESSION: Session = {
  id: '7a1d3c52-0e44-4b8f-a6c9-2f5b9d10e7a3',
  name: 'docs',
  workspace: 'shop-docs',
  kind: 'active',
  activity: 'waiting',
  age: 'recent',
  archivedAt: null,
  interface: 'rucher',
  mode: 'server',
  harness: 'claude-code',
  model: 'opus',
  attachedTo: { kind: 'server' },
  title: 'docs [rucher]',
  runTag: 'cc·opus',
  waitingCount: 1,
  can: {
    resume: false,
    takeOver: false,
    close: true,
    archive: true,
    message: true,
    compact: false,
  },
};

// What the session's agents with a report hand on.
function attachableOf(
  agents: readonly AgentView[],
): Snapshot['workspaces'][number]['sessions'][number]['attachable'] {
  return agents
    .filter((agent) => agent.reportPath)
    .flatMap((agent) => [
      ...(agent.kind === 'plan'
        ? [
            {
              label: `the plan of ${agent.name}`,
              attachment: {
                type: 'deliverable' as const,
                agent: agent.name,
                section: 'plan' as const,
              },
            },
          ]
        : []),
      {
        label: `the report of ${agent.name}`,
        attachment: { type: 'deliverable' as const, agent: agent.name, section: 'report' as const },
      },
      {
        label: `the summary of ${agent.name}`,
        attachment: { type: 'for_main' as const, agent: agent.name },
      },
    ]);
}

// What the server computes from a session's mode, holder and age.
function withCan(session: Session): Session {
  const live = session.age !== 'archived';
  const served = session.mode === 'server';
  const held = session.attachedTo !== null;
  session.holder = !held ? 'none' : session.attachedTo?.kind === 'server' ? 'server' : 'terminal';
  session.can = {
    resume: served && !held && live,
    takeOver: !served && !held && live,
    close: served && session.attachedTo?.kind === 'server',
    detach: held && live,
    archive: live && (session.activity === 'idle' || !held),
    done: session.activity === 'idle' && session.age === 'recent',
    ...(session.activity !== 'idle' &&
      live && {
        doneBlocked: `the session is ${session.activity === 'running' ? 'working' : 'waiting on you'}`,
      }),
    hide: session.activity === 'idle' && session.age === 'past',
    pin: live && !session.pinned,
    unpin: live && session.pinned === true,
    message: served && live,
    compact: false,
    rename: live && (served || !held),
  };
  return session;
}

// Idle sessions of the first workspace, one per age, to show every group; the task is what a
// search finds in them.
const AGED = [
  ['old-search', 'past', 'search the catalog'],
  ['legacy-import', 'dormant', 'import the legacy orders'],
  ['spike-cache', 'dormant', 'cache spike'],
  ['dead-end', 'archived', 'abandoned idea'],
] as const;
const AGED_SESSIONS: Session[] = AGED.map(([name, age], index) =>
  withCan({
    ...structuredClone(DOCS_SESSION),
    id: `00000000-0000-4000-8000-00000000010${index}`,
    name,
    workspace: 'shop',
    activity: 'idle',
    waitingCount: 0,
    age,
    archivedAt: age === 'archived' ? '2026-04-01T09:00:00.000Z' : null,
    attachedTo: null,
    lastActiveAt: `2026-05-0${index + 1}T09:00:00.000Z`,
  }),
);
// Terminal sessions: one still open there, one the server can take over.
const TERMINAL_SESSIONS: Session[] = (['term-open', 'term-free'] as const).map((name, index) =>
  withCan({
    ...structuredClone(DOCS_SESSION),
    id: `00000000-0000-4000-8000-00000000020${index}`,
    name,
    title: name,
    workspace: 'shop',
    activity: 'idle',
    age: 'past',
    interface: 'claude-code',
    mode: 'interactive',
    waitingCount: 0,
    attachedTo:
      name === 'term-open'
        ? { kind: 'interactive', pid: 4242, pidStart: '1', at: '2026-05-01T09:00:00.000Z' }
        : null,
    lastActiveAt: `2026-05-0${index + 1}T08:00:00.000Z`,
  }),
);
const AGED_TASKS = new Map<string, string>(AGED.map(([name, , task]) => [name, task]));

// The served session's main reads a long conversation, paged as the server does, ending with the
// fixture's entries; its agents a shorter one.
const FIXTURE_HISTORY = chatHistory.response.result
  .messages as MethodResult<'chat.history'>['messages'];
const { entries: MAIN_HISTORY, actions: MAIN_ACTIONS } = withActions(
  longConversation(120, 'h', FIXTURE_HISTORY),
  FIXTURE_HISTORY.length,
);
const AGENT_HISTORY = longConversation(20, 'a');

const CANNED: Partial<Record<MethodName, unknown>> = {
  'kinds.list': kindsList.response.result,
  'presets.list': presetsList.response.result,
  'server.status': serverStatus.response.result,
  'workspace.list': {
    workspaces: [...workspaceList.response.result.workspaces, DOCS_WORKSPACE],
  },
};

// A preset sets the kind and mode a launch leaves out, and says where each value came from.
function presetLaunch(params: Record<string, unknown>): Record<string, unknown> {
  if (typeof params.preset !== 'string') return params;
  const name = params.preset;
  const preset = presetsList.response.result.presets.find((row) => row.name === name);
  if (!preset?.valid) throw new Error(`No preset named ${name}: see rucher presets list`);
  const mission = typeof params.mission === 'string' ? params.mission.trim() : '';
  if (!mission && !params.task) throw new Error(`Preset ${name} needs a mission`);
  const slug = mission
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 3)
    .join('-');
  return {
    ...params,
    name: params.name ?? (slug || name),
    task: params.task ?? mission,
    kind: params.kind ?? preset.kind,
    mode: params.mode ?? preset.mode,
  };
}

// A second harness, in the state `?mock&second=` asks for.
export type MockSecond = 'missing' | 'offline' | 'ready';
const SECOND_REFUSALS: Record<MockSecond, string | undefined> = {
  missing: 'Grok Build is not installed',
  offline: 'no account is connected',
  ready: undefined,
};

function sessionChoices(
  params: Record<string, unknown>,
  second: MockSecond,
): MethodResult<'session.choices'> {
  const base = structuredClone(
    sessionChoicesFixture.response.result,
  ) as MethodResult<'session.choices'>;
  const unavailable = SECOND_REFUSALS[second];
  const other = params.harness === 'grok-build';
  const model = typeof params.model === 'string' ? params.model : null;
  const offered = other ? ['scripted-2'] : base.models.map((one) => one.id);
  const efforts = other ? ['high' as const] : base.efforts;
  const effort = params.effort as Suggestion['effort'] | undefined;
  const unheld = [
    ...(model && !offered.includes(model) ? ['model' as const] : []),
    ...(effort && !efforts.includes(effort) ? ['effort' as const] : []),
  ];
  return {
    ...base,
    ...(unheld.length ? { unheld } : {}),
    model: model ?? (other ? null : base.model),
    harnesses: [
      { id: 'claude-code' },
      { id: 'grok-build', ...(unavailable ? { unavailable } : {}) },
    ],
    // Its account takes one model and one effort.
    ...(other
      ? {
          harness: 'grok-build',
          effort: null,
          models: [{ id: 'scripted-2', label: 'Scripted 2', default: true }],
          efforts: ['high'],
        }
      : {}),
  };
}

// The fixture's proposal, resolved again for the kind and the mode asked.
function suggest(params: Record<string, unknown>, second: MockSecond = 'ready'): Suggestion {
  const base = structuredClone(launchSuggest.response.result) as Suggestion;
  const kind = typeof params.kind === 'string' ? params.kind : 'implement';
  const row = kindsList.response.result.kinds.find((item) => item.name === kind);
  if (!row?.valid) throw new Error(`No kind ${kind}`);
  const mode: Suggestion['mode'] =
    (params.mode as Suggestion['mode'] | undefined) ?? (row.mode === 'cold' ? 'cold' : 'fork');
  const task = typeof params.task === 'string' ? params.task : undefined;
  const cold = mode === 'cold';
  const repos = row.access?.[0] === 'isolated' ? base.repos : [];
  const unavailable = SECOND_REFUSALS[second];
  const other = params.harness === 'grok-build';
  return {
    ...base,
    kind,
    chain: null,
    stepIndex: null,
    mode,
    model: typeof params.model === 'string' ? params.model : base.model,
    effort: (params.effort as Suggestion['effort'] | undefined) ?? null,
    repos,
    harnesses: [
      { id: 'claude-code' },
      { id: 'grok-build', ...(unavailable ? { unavailable } : {}) },
    ],
    ...(typeof params.model === 'string' && (params.model === 'scripted-2') !== other
      ? { unheld: ['model' as const] }
      : {}),
    // Its account takes one model and one effort.
    ...(other
      ? {
          harness: 'grok-build' as const,
          model: typeof params.model === 'string' ? params.model : null,
          models: [{ id: 'scripted-2', label: 'Scripted 2', default: true }],
          modelEfforts: ['high' as const],
        }
      : {}),
    mission: cold ? `${task ?? 'The task'}.` : null,
    thenLabel: null,
    label: task ? (task.split(/(?<=[.!?])\s/)[0] ?? null) : null,
    name: task
      ? task
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter(Boolean)
          .slice(0, 3)
          .join('-')
      : null,
    problems: [
      ...(other && unavailable ? [`grok-build cannot run ${kind}: ${unavailable}`] : []),
      ...(cold && typeof params.mission === 'string' && !params.mission.trim()
        ? ['A cold agent does not see the conversation: it needs a mission']
        : []),
      ...(repos.length > 1 && !params.repo
        ? ['implement works in a worktree and the workspace has several repos: name the repo']
        : []),
    ],
  };
}

type Played = [method: string, params: Record<string, unknown>];

// One scripted turn of a runner, in two stretches of work around a note: thinking, a read and a
// search, thinking again with the note, a failing command, thinking, the fix and the passing run,
// then the reply in deltas and the context gauge, past the compaction suggestion from the third
// turn on.
function turn(from: Record<string, string>, text: string, n: number): Played[] {
  const id = `mock-${n}`;
  const reply = `Mocked reply to: ${text}`;
  type Outcome = { status: 'done' } | { status: 'failed'; output: string };
  const tool = (key: string, name: string, input: Record<string, string>) => ({
    ...from,
    id: `${id}-${key}`,
    ...mockCall(name, input),
  });
  const started = (key: string, name: string, input: Record<string, string>): Played => [
    'chat.tool',
    { ...tool(key, name, input), raw: input, status: 'started' },
  ];
  const ended = (
    key: string,
    name: string,
    input: Record<string, string>,
    outcome: Outcome = { status: 'done' },
  ): Played => ['chat.tool', { ...tool(key, name, input), raw: null, ...outcome }];
  const call = (
    key: string,
    name: string,
    input: Record<string, string>,
    outcome?: Outcome,
  ): Played[] => [started(key, name, input), ended(key, name, input, outcome)];
  const progress = (doing: string | null, category?: string): Played => [
    'chat.progress',
    { ...from, doing, ...(category ? { category } : {}) },
  ];
  const writing = (category: string, ...played: Played[]): Played[] => [
    progress('call', category),
    progress(null),
    ...played,
  ];
  const thought = (messageId: string, thinking: string, durationMs: number): Played => [
    'chat.reasoning',
    { ...from, messageId, text: thinking, durationMs },
  ];
  const note = 'Two tests fail, fixing them.';
  return [
    progress('thinking'),
    thought(`${id}-a`, 'Read the cache first.', 2400),
    progress(null),
    ...writing('read', started('t1', 'Read', { file_path: 'src/cache.ts' })),
    ...writing('search', started('t2', 'Grep', { pattern: 'createClient' })),
    ended('t1', 'Read', { file_path: 'src/cache.ts' }),
    ended('t2', 'Grep', { pattern: 'createClient' }),
    progress('thinking'),
    thought(`${id}-n`, 'The search found the client: run the tests.', 1800),
    progress(null),
    progress('writing'),
    ['chat.message', { ...from, messageId: `${id}-n`, role: 'assistant', text: note }],
    progress(null),
    ...writing(
      'run',
      ...call(
        't3',
        'Bash',
        { command: 'pnpm test' },
        { status: 'failed', output: '2 tests failed' },
      ),
    ),
    progress('thinking'),
    thought(`${id}-b`, 'Fix the client, then run the tests again.', 3100),
    progress(null),
    ...writing('edit', ...call('t4', 'Edit', { file_path: 'src/cache.ts' })),
    ...writing('run', ...call('t5', 'Bash', { command: 'pnpm test' })),
    progress('writing'),
    ...reply
      .split(/(?<= )/)
      .map((word): Played => ['chat.delta', { ...from, messageId: `${id}-r`, text: word }]),
    ['chat.message', { ...from, messageId: `${id}-r`, role: 'assistant', text: reply }],
    progress(null),
    [
      'context',
      {
        ...from,
        tokens: 200_000 + n * 40_000,
        compactAt: 367_000,
        window: 400_000,
        autoCompact: true,
        compactSuggested: 200_000 + n * 40_000 > 367_000 * 0.8,
      },
    ],
  ];
}

const SPEC_FOLDERS: SpecFolderView[] = [
  {
    level: 'workspace',
    holders: [{ level: 'workspace' }],
    path: '/home/dev/src/shop-api/specs',
    indexFile: 'rucher-index.yaml',
    revision: '45',
    entries: [
      { id: 'overview', path: 'overview.md', description: 'Framing of the shop' },
      { id: 'checkout', path: 'checkout.md', description: 'Checkout in the web shop' },
    ],
    changed: [
      {
        ref: 'checkout#9.2',
        entry: 'checkout',
        change: 'modified',
        readers: [
          {
            session: 'shop-cache',
            agent: 'cache',
            job: 'cache layer',
            revision: '44',
            readAt: '2026-12-20T09:00:00.000Z',
          },
        ],
      },
    ],
    outdated: ['checkout'],
    unlisted: ['draft.md'],
    problems: [],
    regen: { folder: '/home/dev/src/shop-api/specs', entries: ['checkout'] },
  },
];

// A server answering from the protocol's fixtures, in the page: states without a real server.
// It plays resolving a permission, a scripted turn of the main, a launch, a new session, the
// references and the gestures of `gestures.ts`.
interface Wake {
  label: string;
  title: string;
  what: string;
  passed?: string;
}

const WAKES: Wake[] = [
  {
    label: 'Session woken up · job-branch passed your message on',
    title: 'From job-branch',
    what: 'You told it something that concerns this session.',
    passed:
      'job-branch relays, in its own words:\nThe release moves to Friday.\nYou told job-branch:\nShip on Friday, and tell the session.',
  },
  {
    label: 'Session woken up · api-schema ended',
    title: 'From api-schema',
    what: 'It handed in its report.',
  },
];

function wakeNotice({ title, what, passed }: Wake, waits: boolean) {
  const when = waits
    ? 'On hold: this session reads it after your next message, or now if you send it.'
    : 'This session reads it when its turn ends.';
  return {
    title,
    text: `${what} ${when} This message asks nothing of you.`,
    ...(passed ? { details: { label: 'What was passed on', text: passed } } : {}),
    removal: 'Removed, this session is never told.',
  };
}

export function serveMock(
  transport: Transport,
  given?: Snapshot,
  stepMs = 150,
  // Plays a job whose steps go through their states.
  { liveJob = false, second = 'ready' as MockSecond, destinations = false } = {},
): void {
  const state = given ?? withDocs(withAgent(structuredClone(snapshot.response.result) as Snapshot));
  const emit = (method: string, params: Record<string, unknown>) =>
    transport.send(encodeLine(notification(method, params)));
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let turns = 0;
  const sessions = [
    ...(structuredClone(sessionList.response.result.sessions) as Session[]).map(
      (session): Session => ({ ...session, activity: 'waiting' }),
    ),
    structuredClone(DOCS_SESSION),
    ...structuredClone(AGED_SESSIONS),
    ...structuredClone(TERMINAL_SESSIONS),
  ] as Session[];
  const references = (structuredClone(refList.response.result.references) as Reference[]).filter(
    (reference) => reference.scope === 'session',
  );

  const specFolders = structuredClone(SPEC_FOLDERS);

  function moveSpec(path: string, from?: SpecHolder, to?: SpecHolder): void {
    let folder = specFolders.find((item) => item.path === path);
    const same = (one: SpecHolder) => (other: SpecHolder) =>
      one.level === other.level && one.session === other.session && one.agent === other.agent;
    if (to) {
      if (!folder) {
        folder = { ...structuredClone(SPEC_FOLDERS[0]!), path, level: to.level, holders: [] };
        specFolders.push(folder);
      }
      if (!folder.holders.some(same(to))) folder.holders.push(to);
    }
    if (folder && from && !(to && same(from)(to))) {
      folder.holders = folder.holders.filter((holder) => !same(from)(holder));
    }
    if (folder?.holders.length === 0) specFolders.splice(specFolders.indexOf(folder), 1);
    else if (folder) folder.level = folder.holders[0]!.level;
    const sessions = new Set([from, to].flatMap((holder) => holder?.session ?? []));
    for (const session of sessions) queueMicrotask(() => changed(session, 'spec_folder'));
    // A workspace's folder is told of no session.
    if ([from, to].some((holder) => holder?.level === 'workspace')) {
      queueMicrotask(() => changed(null, 'spec_folder', 'shop'));
    }
  }

  // The desk follows Carnet through the feed: a session change makes it read the state again.
  function changed(session: string | null, entity = 'session', id = session!): void {
    state.seq += 1;
    const change = {
      seq: state.seq,
      at: new Date().toISOString(),
      workspace: 'shop',
      session,
      entity,
      id,
      op: 'update',
      payload: null,
    };
    emit('changes', { changes: [change] });
  }

  const gestures = mockGestures(state, changed);
  const settings = createSettingsMock();
  const job = liveJob
    ? mockLiveJob(state.workspaces[0]!.sessions[0]!, changed, stepMs * 20, (line) =>
        emit('job.changed', { session: sessions[0]!.id, line }),
      )
    : undefined;
  function playRooms([room, ...next]: RoomView[]): void {
    if (!room) return;
    state.room = room;
    setTimeout(() => {
      if (next[0]) emit('room.changed', { room: next[0] });
      playRooms(next);
    }, stepMs * 100);
  }
  if (liveJob) playRooms(mockRooms());
  // Items answered here leave the list: the fixtures do not play what a reply does.
  const replied = new Set<string>();

  function sessionView(session: unknown) {
    const view = state.workspaces
      .flatMap((workspace) => workspace.sessions)
      .find((item) => item.id === session);
    if (!view) throw new Error(`No session ${String(session)}`);
    return view;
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

  type Sent = {
    id: string;
    text: string;
    shown: string;
    images?: number;
    firstImage?: number;
    forced?: boolean;
    now?: boolean;
    at?: string;
    // A message the server wrote on its own.
    wake?: Wake;
  };
  // By conversation: the last image number given.
  const lastImages = new Map<string, number>();
  const pictures = ({ images, firstImage }: Sent) => (images ? { images, firstImage } : {});

  // As the server does: the message's images go on from those of the conversations it reaches.
  function numbered(keys: string[], text: string, images: ChatImage[], keep?: number) {
    const last = Math.max(0, ...keys.map((key) => lastImages.get(key) ?? 0));
    const first = keep ?? last + 1;
    const result = renumberImages(text, images, first);
    for (const key of keys) lastImages.set(key, Math.max(last, first + images.length - 1));
    return { text: result.text, numbers: numbersOf(result.images), first };
  }
  // By conversation: what waits for its scripted turn to read it, in the order it goes.
  const unread = new Map<string, Sent[]>();
  const playing = new Set<string>();
  // Conversations whose queue a stop holds until the next message.
  const held = new Set<string>();

  function read(from: Record<string, string>, sent: Sent): void {
    const { id: messageId, shown: text, wake } = sent;
    const said = wake ? { text: wake.label, kind: 'event' as const } : { text, ...pictures(sent) };
    emit('chat.message', { ...from, messageId, role: 'user', ...said });
  }

  // Images do not join a running turn here, so that one moment shows as unavailable.
  function timing(sent: Sent, waits: boolean): SendTiming {
    if (sent.wake) {
      const cut = waits ? {} : { unavailable: 'What an agent hands over never cuts a turn' };
      return {
        chosen: 'turn',
        ...(waits ? { next: 'now' as const } : {}),
        options: [
          { moment: 'turn', label: 'After turn' },
          { moment: 'call', label: 'After this call', unavailable: 'No turn takes it' },
          { moment: 'now', label: 'Now', ...cut },
        ],
      };
    }
    const chosen = sent.now ? 'now' : sent.forced ? 'call' : 'turn';
    const reason = sent.images ? 'This harness cannot add images to a running turn' : undefined;
    const call = chosen === 'turn' ? reason : undefined;
    const next = chosen === 'call' || call ? 'now' : 'call';
    return {
      chosen,
      next,
      options: [
        { moment: 'turn', label: 'After turn' },
        { moment: 'call', label: 'After this call', ...(call ? { unavailable: call } : {}) },
        { moment: 'now', label: 'Now' },
      ],
    };
  }

  const told = ({ wake }: Sent, waits: boolean) =>
    wake && { label: wake.label, notice: wakeNotice(wake, waits) };

  function announce(from: Record<string, string>, sent: Sent): void {
    const state = sent.forced ? 'forced' : 'queued';
    const at = (sent.at ??= new Date().toISOString());
    const { id: messageId, shown: text } = sent;
    const key = `${from.session}/`;
    const waits = held.has(key) || !playing.has(key);
    const choice = from.agent ? {} : { timing: timing(sent, waits) };
    const notice = told(sent, waits);
    emit('chat.queued', {
      ...from,
      messageId,
      text,
      at,
      state,
      ...pictures(sent),
      ...choice,
      ...notice,
    });
  }

  // During a turn, a message to the session waits for its end unless steered into it; one to an
  // agent is read after its next tool result.
  function say(session: string, agent: string | null, sent: Sent, steer = false): void {
    const from = agent ? { session, agent } : { session };
    const key = `${session}/${agent ?? ''}`;
    const released = held.delete(key);
    if (playing.has(key)) {
      const added = { ...sent, forced: steer && !agent };
      const waiting = unread.get(key) ?? [];
      unread.set(key, released ? [added, ...waiting] : [...waiting, added]);
      announce(from, added);
      return;
    }
    if (!agent) tellMain(session, sent.id);
    read(from, sent);
    play(session, agent, sent.text);
  }

  // The turn this opens gets two messages of the server behind it.
  function wakeUp(session: string, sent: Sent): void {
    say(session, null, sent);
    for (const wake of WAKES) {
      say(session, null, { id: crypto.randomUUID(), text: '', shown: wake.label, wake });
    }
  }

  function readWaiting(session: string, agent: string | null): void {
    const key = `${session}/${agent ?? ''}`;
    const waiting = unread.get(key) ?? [];
    const now = waiting.filter((sent) => agent || sent.forced);
    unread.set(
      key,
      waiting.filter((sent) => !now.includes(sent)),
    );
    for (const sent of now) read(agent ? { session, agent } : { session }, sent);
  }

  // The first one waiting opens the next turn; false when none does.
  function dispatch(session: string, agent: string | null): boolean {
    const key = `${session}/${agent ?? ''}`;
    const [next, ...rest] = unread.get(key) ?? [];
    if (!next || held.has(key)) return false;
    unread.set(key, rest);
    read(agent ? { session, agent } : { session }, next);
    play(session, agent, next.text);
    return true;
  }

  function stopTurns(): boolean {
    const running = timers.size > 0;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    playing.clear();
    return running;
  }

  function force(session: string, id: unknown): 'forced' | 'interrupted' | 'none' {
    const key = `${session}/`;
    const waiting = unread.get(key) ?? [];
    const sent = waiting.find((item) => (id === undefined ? !item.forced : item.id === id));
    if (!sent) return 'none';
    held.delete(key);
    const first = [sent, ...waiting.filter((item) => item !== sent)];
    if (!playing.has(key)) {
      unread.set(key, first);
      dispatch(session, null);
      return 'forced';
    }
    if (sent.forced) {
      unread.set(key, first);
      stopTurns();
      dispatch(session, null);
      return 'interrupted';
    }
    sent.forced = true;
    announce({ session }, sent);
    return 'forced';
  }

  function moment(session: string, id: unknown, to: unknown): { refused?: string } {
    const key = `${session}/`;
    const waiting = unread.get(key) ?? [];
    const sent = waiting.find((item) => item.id === id);
    if (!sent) return { refused: 'That message no longer waits in the queue' };
    const option = timing(sent, held.has(key) || !playing.has(key)).options.find(
      (item) => item.moment === to,
    )!;
    if (option.unavailable) return { refused: option.unavailable };
    if (to !== 'now') {
      sent.forced = to === 'call';
      announce({ session }, sent);
      return {};
    }
    held.delete(key);
    for (const other of waiting.filter((item) => item !== sent && item.forced)) {
      other.forced = false;
      announce({ session }, other);
    }
    sent.now = true;
    announce({ session }, sent);
    unread.set(key, [sent, ...waiting.filter((item) => item !== sent)]);
    stopTurns();
    dispatch(session, null);
    return {};
  }

  function play(session: string, agent: string | null, text: string): void {
    const key = `${session}/${agent ?? ''}`;
    playing.add(key);
    if (agent) setAgentActivity(session, agent, 'working');
    else setTurn(session, 'working');
    const steps = turn(agent ? { session, agent } : { session }, text, ++turns);
    // Late timers of different delays can fire out of order: each plays the next step.
    let played = 0;
    steps.forEach((_, index) => {
      const timer = setTimeout(
        () => {
          timers.delete(timer);
          const [method, params] = steps[played++]!;
          emit(method, params);
          if (method === 'chat.tool' && params.status !== 'started') readWaiting(session, agent);
          if (played < steps.length) return;
          playing.delete(key);
          if (dispatch(session, agent)) return;
          if (agent) setAgentActivity(session, agent, 'idle');
          else setTurn(session, null);
        },
        stepMs * (index + 1),
      );
      timers.add(timer);
    });
  }

  // A compaction in its three steps: it starts, then ends with its line and a lower gauge.
  function compact(session: string, agent: string | null): void {
    const from = agent ? { session, agent } : { session };
    const runner = state.runners.find(
      (item) => item.session === session && (item.agent ?? null) === agent,
    );
    emit('chat.compacting', { ...from, active: true });
    if (runner) runner.compacting = true;
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (runner) runner.compacting = false;
      emit('chat.compacting', { ...from, active: false });
      emit('chat.message', {
        ...from,
        messageId: `compacted-${++turns}`,
        role: 'user',
        kind: 'event',
        text: 'Compacted (manual): 180k → 25k tokens',
      });
      emit('context', {
        ...from,
        tokens: 25_000,
        compactAt: 367_000,
        window: 400_000,
        autoCompact: true,
        compactSuggested: false,
      });
    }, stepMs * 20);
    timers.add(timer);
  }

  // Lines queued for the main go with the human's next message to it.
  let queued = [`agent ${RUNNING_AGENT.name} launched by the human (gui) · implement · cold`];
  function tellMain(session: string, messageId: string): void {
    if (queued.length === 0) return;
    const at = new Date().toISOString();
    emit('main.context', { session, lines: queued, via: 'prompt', at, messageId });
    queued = [];
  }

  const jobTitles = new Map<string, string>();
  // By `session/job`: how many times its end was asked, and those ended.
  const endAsks = new Map<string, number>();
  const endedJobs = new Set<string>();
  const atWork = (session: string, agents: readonly string[]) =>
    state.runners.flatMap((runner) =>
      runner.session === session &&
      runner.agent &&
      agents.includes(runner.agent) &&
      runner.activity !== 'idle'
        ? [runner.agent]
        : [],
    );

  function handle(method: string, params: Record<string, unknown>): unknown {
    const played = job ? job.handle(method, params) : NOT_HANDLED;
    if (played !== NOT_HANDLED) return played;
    switch (method) {
      case 'initialize':
        return { protocolVersion: PROTOCOL_VERSION, server: { name: 'rucher', version: 'mock' } };
      case 'state.snapshot':
        return {
          ...state,
          workspaces: state.workspaces.map((workspace) => ({
            ...workspace,
            sessions: workspace.sessions.map((view) => {
              const shown = { ...view, attachable: attachableOf(view.agents) };
              // A state a caller gives is served as it is.
              if (given) return shown;
              const pended = withPending(shown, state.runners);
              const played = job ? job.listed(pended) : pended;
              const listed = destinations ? withDestinations(played) : played;
              const pending = listed.pending.filter((item) => !replied.has(item.id));
              return {
                ...listed,
                jobs: listed.jobs.map((job) => ({
                  ...job,
                  title: jobTitles.get(view.id) ?? job.title,
                  can: {
                    rename: true,
                    stop: atWork(view.id, job.agents).length > 0,
                    ...(job.progress && !endedJobs.has(`${view.id}/${job.id}`)
                      ? { done: MOCK_DONE }
                      : {}),
                  },
                })),
                can: { ...listed.can, rename: listed.mode === 'server' },
                pending,
                entries: entriesOf(pending, view.agents),
                waitingCount: entriesOf(pending, view.agents).length,
              };
            }),
          })),
        };
      case 'state.subscribe':
        return { seq: state.seq, resync: false };
      case 'pending.list': {
        const view = sessionView(params.session);
        const pended = withPending(view, state.runners);
        const listed = (destinations ? withDestinations(pended) : pended).pending.filter(
          (item) => !replied.has(item.id),
        );
        return { items: listed, entries: entriesOf(listed, view.agents) };
      }
      case 'pending.reply': {
        const view = sessionView(params.session);
        const listed = withPending(view, state.runners).pending.filter(
          (item) => !replied.has(item.id),
        );
        const at = listed.findIndex((item) => item.id === params.item);
        if (at < 0) {
          throw new RucherError('PENDING_GONE', `${String(params.item)} no longer waits`);
        }
        const id = String(params.item);
        if (id.startsWith('permission:')) {
          handle('permission.resolve', {
            id: id.slice('permission:'.length),
            decision: params.option === 'deny' || params.option === 'skip' ? 'deny' : 'allow',
            ...(params.answers ? { answers: params.answers } : {}),
          });
        } else replied.add(id);
        queueMicrotask(() => changed(view.id));
        return { line: null, next: listed[at + 1]?.id ?? null };
      }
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
            ...(runner.agent ? { agent: runner.agent } : {}),
            id: params.id,
            decision: params.decision,
            ...(params.scope ? { scope: params.scope } : {}),
          }),
        );
        return { resolved: true };
      }
      case 'chat.send': {
        const session = String(params.session);
        const images = Array.isArray(params.images) ? (params.images as ChatImage[]) : [];
        const target = params.target as ChatTarget;
        const agents = target.to === 'agent' ? [target.name] : [''];
        if (target.to === 'all') agents.push(RUNNING_AGENT.name);
        const typed = typeof params.text === 'string' ? params.text : '';
        const given = images.length
          ? numbered(
              agents.map((agent) => `${session}/${agent}`),
              typed,
              images,
            )
          : undefined;
        const written = given?.text ?? typed;
        const text = written || (images.length > 0 ? '[image]' : '');
        const sent = {
          id: typeof params.messageId === 'string' ? params.messageId : crypto.randomUUID(),
          text,
          shown: shownMessage(written, given?.numbers ?? 0),
          images: images.length,
          ...(given ? { firstImage: given.first } : {}),
        };
        const recipient = target.to === 'agent' ? target.name : '';
        const steer = params.mode === 'steer';
        const busy = playing.has(`${session}/${recipient}`);
        const state = !busy ? 'sent' : steer && !recipient ? 'forced' : 'queued';
        queueMicrotask(() => {
          if (target.to === 'main' && text === 'wake me') return wakeUp(session, sent);
          if (target.to === 'agent') return say(session, target.name, sent);
          say(session, null, sent, steer);
          if (target.to === 'all') say(session, RUNNING_AGENT.name, sent);
        });
        return { accepted: true, messageId: sent.id, state };
      }
      case 'chat.edit': {
        const session = String(params.session);
        const sent = unread.get(`${session}/`)?.find((item) => item.id === params.messageId);
        if (!sent || sent.forced) return { edited: false };
        sent.text = String(params.text);
        if (Array.isArray(params.images)) {
          sent.images = params.images.length;
          const given = numbered(
            [`${session}/`],
            sent.text,
            params.images as ChatImage[],
            sent.firstImage,
          );
          sent.text = given.text;
          sent.firstImage = given.first;
        }
        sent.shown = shownMessage(sent.text, imageRange(sent.images ?? 0, sent.firstImage));
        announce({ session }, sent);
        return { edited: true };
      }
      case 'chat.moment':
        return moment(String(params.session), params.messageId, params.moment);
      case 'chat.force':
        return { state: force(String(params.session), params.messageId) };
      case 'chat.withdraw': {
        const agent = typeof params.agent === 'string' ? params.agent : null;
        const key = `${String(params.session)}/${agent ?? ''}`;
        const waiting = unread.get(key) ?? [];
        const sent = waiting.find((item) => item.id === params.messageId);
        if (!sent) return { withdrawn: false };
        unread.set(
          key,
          waiting.filter((item) => item !== sent),
        );
        const from = { session: params.session, ...(agent ? { agent } : {}) };
        const { id: messageId, shown } = sent;
        emit('chat.withdrawn', { ...from, messageId, text: shown, reason: 'withdrawn' });
        return { withdrawn: true };
      }
      case 'chat.history': {
        if (params.session !== sessions[0]!.id) {
          return { messages: [], start: 0, total: 0, nextImage: 1 };
        }
        const played = params.agent === undefined ? job?.line() : undefined;
        const main = played
          ? [
              ...MAIN_HISTORY,
              {
                id: played.id,
                at: played.at,
                text: played.text,
                role: 'assistant' as const,
                kind: 'job' as const,
                context: [],
              },
            ]
          : MAIN_HISTORY;
        const page = pageHistory(params.agent === undefined ? main : AGENT_HISTORY, {
          ...(typeof params.limit === 'number' ? { limit: params.limit } : {}),
          ...(typeof params.before === 'string' ? { before: params.before } : {}),
          ...(typeof params.after === 'string' ? { after: params.after } : {}),
        });
        const actions = params.agent === undefined ? { actions: MAIN_ACTIONS } : {};
        if (params.before !== undefined || params.after !== undefined) {
          return { ...page, ...actions };
        }
        const agent = typeof params.agent === 'string' ? params.agent : '';
        const queued = (unread.get(`${String(params.session)}/${agent}`) ?? []).map((sent) => ({
          messageId: sent.id,
          text: sent.shown,
          ...pictures(sent),
          at: new Date().toISOString(),
          state: sent.forced ? ('forced' as const) : ('queued' as const),
          ...(agent ? {} : { timing: timing(sent, false), ...told(sent, false) }),
        }));
        const nextImage = (lastImages.get(`${String(params.session)}/${agent}`) ?? 0) + 1;
        const jobs = played ? { jobs: [played] } : {};
        return { ...page, ...actions, ...jobs, queued, nextImage };
      }
      case 'session.list': {
        const views = new Map(
          state.workspaces
            .flatMap((workspace) => workspace.sessions)
            .map((view) => [view.id, view]),
        );
        return {
          sessions: sessions
            .filter(
              (session) =>
                (params.all === true || session.age !== 'archived') &&
                (typeof params.workspace !== 'string' || session.workspace === params.workspace),
            )
            .map((session) => {
              const view = views.get(session.id);
              if (!view) return session;
              if (given) return { ...session, waitingCount: view.waitingCount, mode: view.mode };
              const listed = withPending(view, state.runners);
              const pending = listed.pending.filter((item) => !replied.has(item.id));
              const waitingCount = entriesOf(pending, view.agents).length;
              return { ...session, waitingCount, mode: view.mode };
            }),
        };
      }
      case 'find': {
        const needle = String(params.question).toLowerCase();
        return {
          sessions: sessions
            .filter(
              (session) =>
                session.age !== 'archived' &&
                (params.all === true || session.workspace === params.workspace) &&
                `${session.name} ${AGED_TASKS.get(session.name ?? '') ?? ''}`
                  .toLowerCase()
                  .includes(needle),
            )
            .map((session) => ({
              session,
              hits: [
                {
                  source: 'transcript',
                  title: session.name ?? '',
                  snippet: AGED_TASKS.get(session.name ?? '') ?? `session ${session.name}`,
                  at: session.lastActiveAt ?? new Date().toISOString(),
                },
              ],
              partial: false,
            })),
        };
      }
      case 'session.archive': {
        const session = sessions.find((item) => item.id === params.session);
        if (!session) throw new Error(`No session ${String(params.session)}`);
        if (session.activity !== 'idle') throw new Error(`Session ${session.name} is not idle`);
        session.age = 'archived';
        session.archivedAt = new Date().toISOString();
        session.pinned = false;
        session.attachedTo = null;
        withCan(session);
        queueMicrotask(() => changed(session.id));
        return { session };
      }
      case 'session.done':
      case 'session.hide': {
        const session = sessions.find((item) => item.id === params.session);
        if (!session) throw new Error(`No session ${String(params.session)}`);
        const done = method === 'session.done';
        if (withCan(session).can[done ? 'done' : 'hide'] !== true) {
          throw new Error(`Session ${session.name} is not ${done ? 'recent' : 'past'} and idle`);
        }
        session.age = done ? 'past' : 'dormant';
        session.pinned = false;
        withCan(session);
        queueMicrotask(() => changed(session.id));
        return { session };
      }
      case 'session.pin':
      case 'session.unpin': {
        const session = sessions.find((item) => item.id === params.session);
        if (!session) throw new Error(`No session ${String(params.session)}`);
        session.pinned = method === 'session.pin';
        session.age = 'recent';
        withCan(session);
        queueMicrotask(() => changed(session.id));
        return { session };
      }
      case 'session.resume': {
        const session = sessions.find((item) => item.id === params.session);
        if (!session) throw new Error(`No session ${String(params.session)}`);
        if (session.age === 'archived') throw new Error(`Session ${session.name} is archived`);
        if (session.mode === 'interactive' && params.takeOver !== true) {
          throw new Error(`Session ${session.name} belongs to a terminal`);
        }
        session.mode = 'server';
        session.interface = 'rucher';
        session.attachedTo = { kind: 'server' };
        if (session.age !== 'recent') session.age = 'recent';
        withCan(session);
        queueMicrotask(() => changed(session.id));
        return { session };
      }
      case 'session.close': {
        const session = sessions.find((item) => item.id === params.session);
        if (!session) throw new Error(`No session ${String(params.session)}`);
        session.attachedTo = null;
        withCan(session);
        queueMicrotask(() => changed(session.id));
        return { session };
      }
      case 'session.detach': {
        const session = sessions.find((item) => item.id === params.session);
        if (!session) throw new Error(`No session ${String(params.session)}`);
        if (session.activity !== 'idle' && params.confirmed !== true) {
          return {
            session,
            confirm: `Detaching ${session.name} interrupts the running turn.`,
          };
        }
        session.mode = 'interactive';
        session.interface = 'claude-code';
        session.attachedTo = null;
        session.activity = 'idle';
        withCan(session);
        queueMicrotask(() => changed(session.id));
        return { session };
      }
      case 'agent.resume': {
        const only = params.agents as string[] | undefined;
        const down = state.workspaces
          .flatMap((workspace) => workspace.sessions)
          .filter((view) => params.session === undefined || view.id === params.session)
          .flatMap((view) =>
            view.agents
              .filter((agent) => agent.state === 'down' && (!only || only.includes(agent.name)))
              .map((agent) => ({ session: view.id, agent })),
          );
        const taken = down.map(({ session, agent }) => ({
          session,
          agent: agent.name,
          started: !params.preview,
        }));
        if (!params.preview) {
          for (const { session, agent } of down) {
            agent.state = 'working';
            delete agent.stopped;
            queueMicrotask(() => changed(session));
          }
        }
        return { agents: taken, leftOut: [] };
      }
      case 'command.start': {
        const { room } = state;
        const command = room?.commands.find((one) => one.id === params.key && one.forceStart);
        if (!room || !command) return { started: false, reason: 'it does not wait for room' };
        const { reason: _reason, forceStart: _forceStart, ...kept } = command;
        const text = command.text.replace(/waiting.*/, 'running');
        const running = {
          ...kept,
          state: 'running' as const,
          since: new Date().toISOString(),
          text,
        };
        const commands = room.commands.map((one) => (one === command ? running : one));
        const used = room.used + command.points;
        state.room = {
          ...room,
          used,
          text: room.text.replace(/^\d+/, String(used)),
          commands,
        };
        emit('room.changed', { room: state.room });
        return commandStart.response.result;
      }
      case 'chat.compact':
        compact(
          String(params.session),
          (params.target as ChatTarget).to === 'agent'
            ? (params.target as Extract<ChatTarget, { to: 'agent' }>).name
            : null,
        );
        return { compacted: true };
      case 'chat.commands':
        return chatCommands.response.result;
      case 'queue.reorder': {
        const view = state.workspaces
          .flatMap((workspace) => workspace.sessions)
          .find((item) => item.id === params.session);
        if (!view) throw new Error(`No session ${String(params.session)}`);
        const names = params.agents as string[];
        view.waiting = names.flatMap((name) => view.waiting.filter((agent) => agent.name === name));
        queueMicrotask(() => changed(view.id));
        return { agents: view.waiting.map((agent) => agent.name) };
      }
      case 'session.rename': {
        const session = sessions.find((item) => item.id === params.session);
        if (!session) throw new Error(`No session ${String(params.session)}`);
        const name = String(params.name);
        if (sessions.some((item) => item !== session && item.name === name)) {
          throw new Error(`A session named "${name}" already exists`);
        }
        session.name = name;
        const view = state.workspaces
          .flatMap((workspace) => workspace.sessions)
          .find((item) => item.id === session.id);
        if (view) view.name = name;
        queueMicrotask(() => changed(session.id));
        return { session };
      }
      // Refused with what is missing, then with the commit question, then done.
      case 'job.done': {
        const key = `${String(params.session)}/${Number(params.job)}`;
        const times = (endAsks.get(key) ?? 0) + 1;
        endAsks.set(key, times);
        if (times === 1) {
          const view = sessionView(params.session);
          const shown = job ? job.listed(view) : view;
          const agent = shown.jobs.find((one) => one.id === params.job)?.agents.at(-1);
          throw new RucherError('INVALID_STATUS', 'The job is not done', undefined, {
            stamp: MOCK_DONE.stamp,
            missing: [
              { text: 'Step docs has not started.' },
              ...(agent ? [{ text: `${agent} is still at work.`, agent }] : []),
            ],
          });
        }
        if (params.commit === undefined) {
          throw new RucherError('INVALID_STATUS', 'commit is not said', undefined, {
            stamp: MOCK_DONE.stamp,
            ask: MOCK_ASK,
          });
        }
        endedJobs.add(key);
        queueMicrotask(() => changed(String(params.session)));
        return {
          summary: typeof params.summary === 'string' ? params.summary : 'Closed by the user',
        };
      }
      case 'job.rename': {
        const session = String(params.session);
        const title = String(params.title);
        jobTitles.set(session, title);
        queueMicrotask(() => changed(session));
        return { job: { id: Number(params.job), title } };
      }
      case 'job.stop': {
        const session = String(params.session);
        const agents = sessionView(session).agents.map((agent) => agent.name);
        const interrupted = atWork(session, agents);
        queueMicrotask(() => {
          for (const name of interrupted) setAgentActivity(session, name, 'idle');
        });
        return { interrupted };
      }
      case 'session.choices':
        return sessionChoices(params, second);
      case 'session.create': {
        const choices = sessionChoices(params, second);
        const refused = choices.harnesses.find((one) => one.id === choices.harness)?.unavailable;
        if (refused) throw new Error(refused);
        const other = choices.harness === 'grok-build';
        const name = typeof params.name === 'string' ? params.name : null;
        if (!name && params.kind === 'active') throw new Error('An active session needs a name');
        if (name && sessions.some((session) => session.name === name)) {
          throw new Error(`A session named "${name}" already exists`);
        }
        const session: Session = withCan({
          ...(structuredClone(sessionCreate.response.result.session) as Session),
          id: crypto.randomUUID(),
          name,
          title: `${name ?? 'session'} [rucher]`,
          workspace: String(params.workspace),
          kind: params.kind as Session['kind'],
          activity: 'idle',
          harness: choices.harness,
          model: choices.model,
          ...(typeof params.effort === 'string' ? { effort: params.effort } : {}),
          ...(other ? { runTag: 'gb', runLabel: 'grok' } : {}),
        });
        if (other) {
          session.can.detach = false;
          session.can.detachBlocked = 'grok-build has no terminal interface';
        }
        sessions.push(session);
        queueMicrotask(() => changed(session.id));
        return { session };
      }
      case 'launch.suggest': {
        const suggestion = suggest(presetLaunch(params), second);
        if (typeof params.preset !== 'string') return suggestion;
        const source = `preset ${params.preset} (built-in)`;
        const sources = { mode: source, harness: "the session's", model: null, effort: null };
        return { ...suggestion, sources };
      }
      case 'launch.request': {
        const view = sessionView(params.session);
        const id =
          Math.max(
            0,
            ...state.workspaces.flatMap((w) =>
              w.sessions.flatMap((v) => v.proposals.map((c) => c.id)),
            ),
          ) + 1;
        const request = {
          instruction: String(params.instruction),
          ...(typeof params.kind === 'string' ? { kind: params.kind } : {}),
          ...(typeof params.target === 'string' ? { target: params.target } : {}),
          ...(Array.isArray(params.attachments) ? { attachments: params.attachments } : {}),
        };
        view.proposals.push({
          id,
          status: 'requested',
          request,
          label: request.instruction.split(/(?<=[.!?])\s/)[0]!,
          fields: null,
          problem: null,
          createdAt: new Date().toISOString(),
        });
        queueMicrotask(() => changed(view.id, 'launch_proposal', String(id)));
        setTimeout(() => {
          const proposal = view.proposals.find((item) => item.id === id);
          if (!proposal) return;
          const prepared = suggest(
            { kind: request.kind ?? 'research', task: request.instruction },
            second,
          );
          proposal.status = 'ready';
          proposal.fields = {
            name: prepared.name ?? `launch-${id}`,
            task: request.instruction.split(/(?<=[.!?])\s/)[0]!.slice(0, 80),
            kind: request.kind ?? prepared.kind,
            mode: prepared.mode,
            ...(request.target ? { target: request.target } : {}),
            ...(prepared.mission ? { mission: prepared.mission } : {}),
            ...(destinations ? { destination: PROPOSAL_DESTINATION } : {}),
            why: 'The supervisor decides from the findings whether the change is worth making.',
            done: 'A report names each place to change, with the file and the reason.',
            budget: { tokens: 600_000, timeout: 7200 },
            ...(request.attachments ? { attachments: request.attachments } : {}),
          };
          proposal.budgetText = '600k tokens · 2 h';
          view.activity = 'waiting';
          const listed = sessions.find((session) => session.id === view.id);
          if (listed) listed.activity = 'waiting';
          changed(view.id, 'launch_proposal', String(id));
        }, 800);
        return { proposal: id };
      }
      case 'launch.prepare': {
        const view = sessionView(params.session);
        const proposal = view.proposals.find((item) => item.id === params.proposal);
        if (!proposal) throw new Error(`No launch proposal ${String(params.proposal)}`);
        proposal.status = 'ready';
        proposal.fields = {
          name: String(params.name),
          task: String(params.task),
          ...(typeof params.kind === 'string' ? { kind: params.kind } : {}),
          ...(typeof params.mode === 'string' ? { mode: params.mode as 'fork' | 'cold' } : {}),
          ...(typeof params.target === 'string' ? { target: params.target } : {}),
          ...(typeof params.mission === 'string' ? { mission: params.mission } : {}),
        };
        view.activity = 'waiting';
        const listed = sessions.find((session) => session.id === view.id);
        if (listed) listed.activity = 'waiting';
        queueMicrotask(() => changed(view.id, 'launch_proposal', String(params.proposal)));
        return { proposal };
      }
      case 'launch.dismiss': {
        const view = sessionView(params.session);
        view.proposals = view.proposals.filter((proposal) => proposal.id !== params.proposal);
        queueMicrotask(() => changed(view.id, 'launch_proposal', String(params.proposal)));
        return { proposal: params.proposal };
      }
      case 'agent.create': {
        const view = state.workspaces
          .flatMap((workspace) => workspace.sessions)
          .find((item) => item.id === params.session);
        if (!view) throw new Error(`No session ${String(params.session)}`);
        const held = view.proposals.find((proposal) => proposal.id === params.proposal);
        if (params.proposal !== undefined && held?.status !== 'ready') {
          throw new Error(`Launch proposal ${Number(params.proposal)} is not ready`);
        }
        const fields = held?.fields;
        const launched = presetLaunch({
          ...params,
          name: params.name ?? fields?.name,
          task: params.task ?? fields?.task,
          kind: params.kind ?? fields?.kind,
          mode: params.mode ?? fields?.mode,
        });
        const suggestion = suggest(launched, second);
        if (launched.harness === 'grok-build' && SECOND_REFUSALS[second]) {
          throw new Error(suggestion.problems[0]);
        }
        const agent: AgentView = {
          ...structuredClone(agentCreate.response.result.agent),
          id: 100 + view.agents.length,
          name: typeof launched.name === 'string' ? launched.name : '',
          kind: suggestion.kind,
        };
        view.agents.push(agent);
        view.running.push(agent);
        view.proposals = view.proposals.filter((proposal) => proposal.id !== params.proposal);
        queueMicrotask(() => changed(view.id, 'agent', String(agent.id)));
        return { ...agentCreate.response.result, agent, mode: suggestion.mode };
      }
      case 'apply.status':
        if (!destinations || params.session !== DESTINATION_APPLIES.repos[0]!.stack[0]!.session)
          break;
        return DESTINATION_APPLIES;
      case 'spec.list':
        return { folders: structuredClone(specFolders), groups: [] };
      case 'spec.summary':
        return { attachedHere: 0, fromWorkspace: specFolders.length, detachedFromHere: 0 };
      case 'spec.reattach':
      case 'spec.forget':
      case 'spec.restore':
        return { folder: String(params.folder), place: { level: 'workspace' } };
      case 'spec.attach':
      case 'spec.detach':
      case 'spec.move': {
        const { folder, holder, from, to } = params as {
          folder: string;
          holder?: SpecHolder;
          from?: SpecHolder;
          to?: SpecHolder;
        };
        if (method === 'spec.attach') moveSpec(folder, undefined, holder);
        else if (method === 'spec.detach') moveSpec(folder, holder);
        else moveSpec(folder, from, to);
        return { folder };
      }
      case 'spec.read':
        return {
          file: `${String(params.folder)}/${String(params.entry)}.md`,
          text: `# ${String(params.entry)}\n\n## 9.2 Cart or order\n\nAn open cart is not an order.\n`,
          revision: '45',
        };
      case 'ref.list':
        return { references: references.filter((reference) => !reference.removedAt) };
      case 'ref.add': {
        const reference: Reference = {
          id: Math.max(0, ...references.map((item) => item.id)) + 1,
          session: String(params.session),
          scope: 'session',
          path: String(params.path),
          title: null,
          bytes: 1024,
          missing: false,
          addedAt: new Date().toISOString(),
          removedAt: null,
        };
        references.push(reference);
        queueMicrotask(() => changed(reference.session, 'reference', String(reference.id)));
        return { reference };
      }
      case 'ref.remove': {
        const reference = references.find((item) => String(item.id) === params.ref);
        if (!reference) throw new Error(`No reference ${String(params.ref)}`);
        reference.removedAt = new Date().toISOString();
        queueMicrotask(() => changed(reference.session, 'reference', String(reference.id)));
        return { reference };
      }
      case 'chat.interrupt': {
        const running = stopTurns();
        for (const runner of state.runners.filter((item) => item.compacting)) {
          runner.compacting = false;
          const { session, agent } = runner;
          emit('chat.compacting', { session, ...(agent ? { agent } : {}), active: false });
        }
        const target = params.target as ChatTarget;
        const session = String(params.session);
        const key = `${session}/`;
        const waiting = unread.get(key) ?? [];
        if (waiting.length > 0 && target.to !== 'agent') {
          held.add(key);
          for (const sent of waiting.filter((item) => item.forced || item.wake)) {
            sent.forced = false;
            announce({ session }, sent);
          }
        }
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
    const handled = gestures(method, params);
    if (handled !== NOT_HANDLED) return handled;
    const setting = settings(method, params);
    if (setting !== NOT_HANDLED) {
      if (method !== 'settings.list' && method.startsWith('settings.')) {
        emit('settings.changed', {
          workspace: typeof params.workspace === 'string' ? params.workspace : null,
        });
      }
      return setting;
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
      const failureBody =
        error instanceof RucherError
          ? {
              code: ERROR_CODES.CARNET_ERROR,
              message: error.message,
              data: { ...error.data, code: error.code },
            }
          : { code: ERROR_CODES.NOT_SUPPORTED, message: (error as Error).message };
      transport.send(encodeLine(failure(id, failureBody)));
    }
  });
}

const MOCK_DONE = {
  hint: 'Left empty, the summary reads "Closed by the user".',
  busy: 'Marking as done…',
  stamp: 'mock',
};

const MOCK_ASK = {
  text: 'Applied work of schema, api is not committed.',
  choices: [
    { commit: true, label: 'Commit it', busy: 'Committing…' },
    { commit: false, label: 'Leave it applied', busy: 'Marking as done…' },
  ],
};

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
    compact: true,
    images: true,
  });
  if (state.runners[0]) state.runners[0].images = true;
  return state;
}

// A second workspace with an idle session and one agent waiting on the user.
function withDocs(state: Snapshot): Snapshot {
  const [template] = agentList.response.result.agents;
  const waiting = {
    ...structuredClone(template),
    id: 31,
    name: 'docs-plan',
    reportPath: '/home/dev/.local/share/rucher/workspaces/shop-docs/reports/docs-plan-31.md',
    note: '2 questions on the protocol',
  } as AgentView;
  state.workspaces.push({
    at: state.at,
    workspace: DOCS_WORKSPACE.name,
    sessions: [
      {
        id: DOCS_SESSION.id,
        name: DOCS_SESSION.name,
        kind: 'active',
        activity: 'idle',
        age: 'recent',
        archivedAt: null,
        interface: 'rucher',
        status: 'idle',
        mode: 'server',
        attachedTo: { kind: 'server' },
        title: DOCS_SESSION.title,
        runTag: DOCS_SESSION.runTag,
        waitingCount: 1,
        pending: [],
        jobs: [],
        can: DOCS_SESSION.can,
        turn: null,
        main: null,
        agents: [waiting],
        waiting: [waiting],
        blocked: [],
        running: [],
        proposals: [],
        attachable: [],
      },
    ],
    kinds: [],
  });
  return state;
}
