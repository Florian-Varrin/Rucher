import type {
  MachineUseResult,
  RoomAgent,
  RoomCommand,
  RoomView,
  RoomWait,
} from '@rucher/protocol';
import fixture from '@rucher/protocol/fixtures/state.snapshot.json' with { type: 'json' };

const START = fixture.response.result.room as RoomView;
const [TESTS, BUILD] = START.commands as [RoomCommand, RoomCommand];
const AGENT = TESTS.agent!;

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** What the machine's room goes through: a command waits, runs, ends, and the total comes back. */
export function mockRooms(): RoomView[] {
  const running = { ...TESTS, since: minutesAgo(3) };
  const waiting = { ...BUILD, since: minutesAgo(1) };
  return [
    { ...START, commands: [running, waiting] },
    {
      used: 3,
      total: 8,
      limit: 10,
      lowered: { others: 'memory' },
      text: '30% reserved, 50% free, 20% held back · reduced, other programs are busy',
      shares: { reserved: 30, free: 50, heldBack: 20, keptFree: 0 },
      gauge: { text: '30% reserved', state: 'normal', end: 100 },
      reduced: {
        short: 'reduced, other programs are busy',
        text: 'Other programs are using the memory. Nothing is stopped, and the room comes back by itself.',
      },
      agents: [
        {
          id: AGENT.id,
          now: 1,
          start: 2,
          why: 'calm',
          share: 10,
          text: '10% reserved',
        },
      ],
      waits: [],
      commands: [
        {
          ...BUILD,
          state: 'running',
          since: minutesAgo(0),
          text: 'the session · 20% · running',
        },
      ].map(
        ({ reason: _reason, wait: _wait, forceStart: _forceStart, ...command }) =>
          command as RoomCommand,
      ),
    },
    {
      used: 4,
      total: 10,
      limit: 10,
      text: '40% reserved, 60% free',
      shares: { reserved: 40, free: 60, heldBack: 0, keptFree: 0 },
      gauge: { text: '40% reserved', state: 'normal', end: 100 },
      agents: [
        {
          id: AGENT.id,
          now: 4,
          start: 2,
          why: 'cpu',
          share: 40,
          heavy: { word: 'heavy', reason: 'more processor use' },
          text: 'heavy: more processor use · 40% reserved',
        },
      ],
      waits: [],
      commands: [],
    },
  ];
}

export interface Situation {
  room: RoomView;
  use: MachineUseResult;
}

const GIB = 1024 ** 3;
const SESSION = TESTS.session;
const KEPT = 'Nothing is stopped, and the room comes back by itself.';
const SHORT = 'Waiting for room: 2 heavy agents are running.';

// An agent, its share of the machine and what it really uses: threads, then GiB.
type Holder = [id: number, name: string, share: number, threads: number, gib: number];
const REVIEW: Holder = [21, 'cache-review', 10, 0.4, 1.1];
const LAYER: Holder = [13, 'redis-client', 40, 6.2, 7.5];
const ROUTES: Holder = [22, 'search-routes', 40, 5.1, 9.8];
const DOCS: Holder = [23, 'docs-update', 10, 0.3, 0.9];

const agentOf = ([id, name, share]: Holder): RoomAgent => {
  const heavy = share >= 40;
  return {
    id,
    name,
    session: SESSION,
    now: share / 10,
    start: share / 10,
    share,
    ...(heavy ? { heavy: { word: 'heavy', reason: 'more processor use' } } : {}),
    text: heavy ? `heavy: more processor use · ${share}% reserved` : `${share}% reserved`,
  };
};

const waiting = (share: number, text = SHORT): RoomWait => ({
  id: 24,
  name: 'index-warmup',
  session: SESSION,
  points: share / 10,
  share,
  ...(share >= 40 ? { heavy: { word: 'heavy' } } : {}),
  reason: 'the room is full',
  text,
});

const command = (
  id: string,
  line: string,
  state: RoomCommand['state'],
  text: string,
  agent = { id: 22, name: 'search-routes' },
): RoomCommand => ({
  id,
  session: SESSION,
  agent,
  command: line,
  points: 4,
  share: 40,
  heavy: { word: 'heavy' },
  state,
  since: minutesAgo(2),
  whose: agent.name,
  text,
  ...(state === 'waiting'
    ? {
        reason: 'the room is full',
        wait: 'Waiting for room: another heavy command is running.',
        forceStart: { question: 'Start it without waiting? The machine may slow down or get hot.' },
      }
    : {}),
});

const TEST_RUN = command(
  'cache-22/a1',
  'pnpm test',
  'running',
  'search-routes · heavy · 40% · running',
);

interface Given {
  holders: Holder[];
  shares: [reserved: number, free: number, heldBack: number, keptFree: number];
  text: string;
  state?: 'tight' | 'full';
  reduced?: [short: string, text: string];
  waits?: RoomWait[];
  commands?: RoomCommand[];
  // Of other programs: threads, then GiB.
  others?: [threads: number, gib: number];
}

function situation({
  holders,
  shares: [reserved, free, heldBack, keptFree],
  text,
  state,
  reduced,
  waits = [],
  commands = [],
  others = [1.2, 9],
}: Given): Situation {
  const sum = (values: number[]) => values.reduce((all, one) => all + one, 0);
  const running = commands.filter((one) => one.state === 'running');
  const threads = sum(holders.map((one) => one[3])) + running.length * 8.4;
  const gib = sum(holders.map((one) => one[4])) + running.length * 6.2;
  const split = (total: number, rucher: number, other: number) => ({
    total,
    used: rucher + other,
    rucher,
    others: other,
  });
  return {
    room: {
      used: reserved / 10,
      total: (reserved + free) / 10,
      limit: (100 - keptFree) / 10,
      text,
      shares: { reserved, free, heldBack, keptFree },
      gauge: {
        text: state === 'full' ? 'full' : `${reserved}% reserved`,
        state: state ?? 'normal',
        end: 100,
      },
      ...(reduced ? { reduced: { short: reduced[0], text: reduced[1] } } : {}),
      agents: holders.map(agentOf),
      waits,
      commands,
    },
    use: {
      processors: split(16, threads, others[0]),
      memory: split(32 * GIB, gib * GIB, others[1] * GIB),
      agents: holders.map(([id, , , busy, held]) => ({
        id,
        processors: busy,
        memory: Math.round(held * GIB),
      })),
      commands: running.map(({ id }) => ({ id, processors: 8.4, memory: Math.round(6.2 * GIB) })),
    },
  };
}

/** One room for each thing the machine's gauge can tell. */
export function mockSituations() {
  const heat: Given['reduced'] = ['reduced, it got hot', `The machine got hot. ${KEPT}`];
  return {
    calm: situation({
      holders: [
        [13, 'redis-client', 20, 1.3, 3.2],
        [21, 'cache-review', 10, 0.4, 1.1],
      ],
      shares: [30, 70, 0, 0],
      text: '30% reserved, 70% free',
    }),
    'almost-full': situation({
      holders: [LAYER, ROUTES, DOCS],
      shares: [90, 10, 0, 0],
      text: '90% reserved, 10% free',
      state: 'tight',
    }),
    'agent-waits': situation({
      holders: [LAYER, ROUTES, REVIEW],
      shares: [90, 10, 0, 0],
      text: '90% reserved, 10% free',
      state: 'tight',
      waits: [waiting(40)],
    }),
    'command-waits': situation({
      holders: [LAYER, [22, 'search-routes', 10, 0.1, 1.4], REVIEW],
      shares: [100, 0, 0, 0],
      text: '100% reserved, nothing free',
      state: 'full',
      commands: [
        TEST_RUN,
        command(
          'cache-21/b2',
          'pnpm test:e2e',
          'waiting',
          'cache-review · heavy · 40% · Waiting for room: another heavy command is running.',
          { id: 21, name: 'cache-review' },
        ),
      ],
    }),
    heat: situation({
      holders: [LAYER, ROUTES],
      shares: [80, 0, 20, 0],
      text: '80% reserved, nothing free, 20% held back · reduced, it got hot',
      state: 'full',
      reduced: heat,
      waits: [waiting(20, 'Waiting for room: room is reduced, the machine got hot.')],
    }),
    others: situation({
      holders: [LAYER, REVIEW],
      shares: [50, 10, 40, 0],
      text: '50% reserved, 10% free, 40% held back · reduced, other programs are busy',
      reduced: [
        'reduced, other programs are busy',
        `Other programs are using the processors. ${KEPT}`,
      ],
      others: [8, 14],
    }),
    detail: situation({
      holders: [LAYER, [22, 'search-routes', 10, 0.1, 1.4], REVIEW],
      shares: [100, 0, 0, 0],
      text: '100% reserved, nothing free',
      state: 'full',
      commands: [TEST_RUN],
      waits: [waiting(40, 'Waiting for room: redis-client and pnpm test are heavy.')],
    }),
    full: situation({
      holders: [LAYER, ROUTES, REVIEW, DOCS],
      shares: [100, 0, 0, 0],
      text: '100% reserved, nothing free',
      state: 'full',
    }),
    'kept-free': situation({
      holders: [[13, 'redis-client', 20, 1.3, 3.2], REVIEW],
      shares: [30, 40, 0, 30],
      text: '30% reserved, 40% free, 30% kept free by your setting',
    }),
  } satisfies Record<string, Situation>;
}

export type SituationName = keyof ReturnType<typeof mockSituations>;
