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
      text: '3 of 8 points used · limit 10, lowered: other programs use the memory',
      agents: [
        {
          id: AGENT.id,
          now: 1,
          start: 2,
          why: 'calm',
          text: '1 point, 2 at the start · last change: less use',
        },
      ],
      waits: [],
      commands: [
        {
          ...BUILD,
          state: 'running',
          since: minutesAgo(0),
          text: 'the session · 2 points · running',
        },
      ].map(({ reason: _reason, forceStart: _forceStart, ...command }) => command as RoomCommand),
    },
    {
      used: 4,
      total: 10,
      limit: 10,
      text: '4 of 10 points used',
      agents: [
        {
          id: AGENT.id,
          now: 4,
          start: 2,
          why: 'cpu',
          text: '4 points, 2 at the start · last change: more processor use',
        },
      ],
      waits: [],
      commands: [],
    },
  ];
}
