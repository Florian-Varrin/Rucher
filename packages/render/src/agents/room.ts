import {
  type PointsCause,
  pointsWord,
  type RoomAgent,
  type RoomCommand,
  type RoomGauge,
  type RoomHeavy,
  type RoomLowered,
  type RoomReduced,
  type RoomShares,
  type RoomView,
  type RoomWait,
} from '@rucher/protocol';
import { ROOM_FULL } from './machine.ts';
import { formatDuration } from './resources.ts';

type Untold<Told> = Omit<Told, 'text' | 'share' | 'heavy' | 'wait' | 'whose'>;

/** The room as measured and decided, before it is put in words. */
export interface RoomData extends Omit<
  Untold<RoomView>,
  'agents' | 'waits' | 'commands' | 'shares' | 'gauge' | 'reduced'
> {
  // The real capacity of the machine in points; absent until it is read.
  computed?: number | undefined;
  agents: readonly (Untold<RoomAgent> & { forHuman?: boolean })[];
  // `reduced`: it would start, were the total at the limit.
  waits: readonly (Untold<RoomWait> & { reduced?: boolean })[];
  commands: readonly (Untold<RoomCommand> & { reduced?: boolean })[];
}

const COMMAND_CHARS = 80;
const NAMED_MAX = 2;
const TIGHT = 0.85;

const CHANGED: Record<PointsCause, string> = {
  cpu: 'more processor use',
  memory: 'more memory use',
  calm: 'more processor or memory use',
  command: 'its heavy command',
  paused: 'kept from before a pause',
};

const AT_START = 'the load it started with';

const LOWERED = {
  heat: { short: 'it got hot', long: 'the machine got hot', text: 'The machine got hot.' },
  cpu: {
    short: 'other programs are busy',
    long: 'other programs are busy',
    text: 'Other programs are using the processors.',
  },
  memory: {
    short: 'other programs are busy',
    long: 'other programs are busy',
    text: 'Other programs are using the memory.',
  },
};

const loweredCause = ({ heat, others }: RoomLowered = {}) =>
  heat ? LOWERED.heat : others && LOWERED[others];

function reducedOf({ total, limit, lowered }: RoomData): RoomReduced | undefined {
  if (total >= limit) return undefined;
  const cause = loweredCause(lowered);
  const kept = 'Nothing is stopped, and the room comes back by itself.';
  return {
    short: cause ? `reduced, ${cause.short}` : 'reduced',
    text: cause ? `${cause.text} ${kept}` : kept,
  };
}

/** Points as a share of the machine, in whole percents. */
export const roomShare = (points: number, computed: number) =>
  Math.round((points * 100) / computed);

// Rounded so that they still add up: the largest remainders go up.
function rounded(values: readonly number[]): number[] {
  const floors = values.map(Math.floor);
  const total = Math.round(values.reduce((sum, value) => sum + value, 0));
  const up = values
    .map((value, index) => ({ index, rest: value - floors[index]! }))
    .sort((a, b) => b.rest - a.rest)
    .slice(0, total - floors.reduce((sum, value) => sum + value, 0));
  for (const { index } of up) floors[index]! += 1;
  return floors;
}

function sharesOf({ used, total, limit, computed }: RoomData): RoomShares | undefined {
  if (!computed) return undefined;
  const end = Math.max(computed, limit);
  const [reserved, free, heldBack, keptFree] = rounded(
    [
      Math.min(used, end),
      Math.max(0, total - used),
      Math.max(0, limit - Math.max(total, used)),
      Math.max(0, end - Math.max(limit, used)),
    ].map((points) => (points * 100) / computed),
  ) as [number, number, number, number];
  return { reserved, free, heldBack, keptFree };
}

function gaugeOf(data: RoomData, shares: RoomShares): RoomGauge {
  const { used, total, waits, commands } = data;
  const waiting = [...waits, ...commands].some(({ reason }) => reason !== undefined);
  const full = used >= total;
  return {
    text: full ? 'full' : `${shares.reserved}% reserved`,
    state: full ? 'full' : waiting || used >= total * TIGHT ? 'tight' : 'normal',
    end: Object.values(shares).reduce((sum, share) => sum + share, 0),
  };
}

function roomText(shares: RoomShares | undefined, reduced: RoomReduced | undefined): string {
  if (!shares) return 'the machine is not read yet';
  const { reserved, free, heldBack, keptFree } = shares;
  const parts = [
    `${reserved}% reserved`,
    free > 0 ? `${free}% free` : 'nothing free',
    heldBack > 0 && `${heldBack}% held back`,
    keptFree > 0 && `${keptFree}% kept free by your setting`,
  ].filter(Boolean);
  return [parts.join(', '), reduced?.short].filter(Boolean).join(' · ');
}

// The share and the word of what takes so many points.
function weight(points: number, computed: number | undefined, reason?: string) {
  const word = pointsWord(points) as RoomHeavy['word'] | undefined;
  return {
    ...(computed ? { share: roomShare(points, computed) } : {}),
    ...(word ? { heavy: { word, ...(reason ? { reason } : {}) } } : {}),
  };
}

function loadReason({ now, start, why }: Untold<RoomAgent>): string {
  if (why === 'calm' && now < start) return 'less than it started with';
  return why && (why !== 'calm' || now > start) ? CHANGED[why] : AT_START;
}

function agentText({ share, heavy }: Pick<RoomAgent, 'share' | 'heavy'>): string {
  const reserved = share === undefined ? undefined : `${share}% reserved`;
  const word = heavy && `${heavy.word}: ${heavy.reason}`;
  return [word, reserved].filter(Boolean).join(' · ');
}

/** Who holds room, as far as a sentence names them. */
export interface Holders {
  lowered?: RoomLowered | undefined;
  // `forHuman`: it holds room only to wait for the human.
  agents: readonly { id: number; name?: string | undefined; now: number; forHuman?: boolean }[];
  commands: readonly { command: string; points: number; state: RoomCommand['state'] }[];
}

// The heavy ones at work, none unless they hold most of what is used.
function heavyHolders({ agents, commands }: Holders) {
  const running = commands.filter(({ state }) => state === 'running');
  const heavy = {
    agents: agents.filter(({ now, forHuman }) => !forHuman && pointsWord(now)),
    commands: running.filter(({ points }) => pointsWord(points)),
  };
  const sum = (points: readonly number[]) => points.reduce((all, one) => all + one, 0);
  const used = sum([...agents.map(({ now }) => now), ...running.map(({ points }) => points)]);
  const theirs = sum([
    ...heavy.agents.map(({ now }) => now),
    ...heavy.commands.map(({ points }) => points),
  ]);
  const most = theirs * 2 > used;
  return {
    agents: most ? heavy.agents.map(({ id, name }) => name ?? `agent ${id}`) : [],
    commands: most ? heavy.commands.map((one) => oneLine(one.command)) : [],
    running: running.length,
  };
}

function listed(names: readonly string[]): string {
  const rest = names.length - NAMED_MAX;
  const shown = rest > 0 ? [...names.slice(0, NAMED_MAX), `${rest} more`] : [...names];
  const last = shown.pop()!;
  return shown.length > 0 ? `${shown.join(', ')} and ${last}` : last;
}

// Undefined when nothing at work explains it.
function fullRoom(
  data: Holders,
  command: boolean,
  reduced: boolean | undefined,
): string | undefined {
  if (reduced) {
    const cause = loweredCause(data.lowered);
    return cause ? `room is reduced, ${cause.long}` : 'room is reduced';
  }
  const holders = heavyHolders(data);
  if (command && holders.running > 0) return 'another heavy command is running';
  const names = [...holders.agents, ...holders.commands];
  if (names.length === 0) return undefined;
  if (holders.commands.length === 0) {
    return names.length === 1
      ? '1 heavy agent is running'
      : `${names.length} heavy agents are running`;
  }
  if (holders.agents.length === 0 && names.length === 1) return 'a heavy command is running';
  return `${listed(names)} ${names.length === 1 ? 'is' : 'are'} heavy`;
}

/**
 * Why something waits, in one sentence. `reason` is the decider's stable one, which may name who
 * only waits for the human.
 */
export function waitSentence(
  data: Holders,
  {
    reason,
    command,
    reduced,
  }: { reason?: string | undefined; command?: boolean; reduced?: boolean | undefined },
): string {
  if (reason === undefined) return 'Waiting for its turn to start.';
  const idle = reason.startsWith(`${ROOM_FULL}: `) ? reason.slice(ROOM_FULL.length + 2) : undefined;
  const said =
    reason === ROOM_FULL || idle !== undefined
      ? [fullRoom(data, command === true, reduced), idle].filter(Boolean).join('; ') || ROOM_FULL
      : reason;
  return `Waiting for room: ${said}.`;
}

function whoseCommand({ agent, check }: Pick<RoomCommand, 'agent' | 'check'>): string {
  if (check === 'commit') return 'check before the commit';
  if (check) return agent ? `apply check of ${agent.name}` : 'apply check';
  return agent?.name ?? 'the session';
}

function commandWords(data: RoomData, command: RoomData['commands'][number]) {
  const { points, state, reason, reduced } = command;
  const told = weight(points, data.computed);
  const wait =
    state === 'waiting' && reason
      ? waitSentence(data, { reason, reduced: reduced === true, command: true })
      : undefined;
  const reserved = told.share === undefined ? undefined : `${told.share}%`;
  const whose = whoseCommand(command);
  const text = [whose, told.heavy?.word, reserved, wait ?? state].filter(Boolean).join(' · ');
  return { ...told, whose, ...(wait ? { wait } : {}), text };
}

export const START_QUESTION = 'Start it without waiting? The machine may slow down or get hot.';

/** The room with each of its parts in words. */
export function roomView(data: RoomData): RoomView {
  const { computed, ...view } = data;
  const shares = sharesOf(data);
  const reduced = reducedOf(data);
  return {
    ...view,
    text: roomText(shares, reduced),
    ...(shares ? { shares, gauge: gaugeOf(data, shares) } : {}),
    ...(reduced ? { reduced } : {}),
    agents: data.agents.map((agent) => {
      const { forHuman: _, ...one } = agent;
      const told = weight(one.now, computed, loadReason(one));
      return { ...one, ...told, text: agentText(told) };
    }),
    waits: data.waits.map(({ reduced: less, ...one }) => ({
      ...one,
      ...weight(one.points, computed),
      text: waitSentence(data, { ...one, reduced: less === true }),
    })),
    commands: data.commands.map((one) => {
      const { reduced: _, ...command } = one;
      return { ...command, ...commandWords(data, one) };
    }),
  };
}

// An agent writes its command: nothing in it may move a terminal's cursor.
function oneLine(command: string): string {
  const line = command.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  const chars = Array.from(line);
  return chars.length > COMMAND_CHARS ? `${chars.slice(0, COMMAND_CHARS - 1).join('')}…` : line;
}

/** A heavy command as a line; one of another session than `session` names its own. */
export function commandLine(command: RoomCommand, now: Date, session?: string): string {
  const seconds = (now.getTime() - Date.parse(command.since)) / 1000;
  const { id, name } = command.session;
  return [
    oneLine(command.command),
    id === session ? undefined : (name ?? id.slice(0, 8)),
    command.text,
    // Under a minute, the time tells nothing.
    seconds >= 60 ? formatDuration(seconds) : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

export const COMMANDS_HEADER = 'Heavy commands';
