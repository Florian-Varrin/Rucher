import type { RoomCommand, RoomView } from '@rucher/protocol';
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
      ].map(({ reason: _reason, forceStart: _forceStart, ...command }) => command as RoomCommand),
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
