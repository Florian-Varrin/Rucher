import type {
  PointsCause,
  RoomAgent,
  RoomCommand,
  RoomLowered,
  RoomView,
  RoomWait,
} from '@rucher/protocol';
import { formatDuration } from './resources.ts';

type Untold<Told> = Omit<Told, 'text'>;

/** The room as measured and decided, before it is put in words. */
export interface RoomData extends Omit<Untold<RoomView>, 'agents' | 'waits' | 'commands'> {
  agents: readonly Untold<RoomAgent>[];
  waits: readonly Untold<RoomWait>[];
  commands: readonly Untold<RoomCommand>[];
}

const COMMAND_CHARS = 80;

const counted = (points: number) => `${points} ${points === 1 ? 'point' : 'points'}`;

const CHANGED: Record<PointsCause, string> = {
  cpu: 'more processor use',
  memory: 'more memory use',
  calm: 'less use',
  command: 'its heavy command holds its own points',
  paused: 'kept from before its pause',
};

function loweredText({ heat, others }: RoomLowered): string {
  const reasons = [
    heat && 'the machine was hot',
    others && `other programs use the ${others === 'cpu' ? 'processors' : 'memory'}`,
  ].filter(Boolean);
  return reasons.length > 0 ? `, lowered: ${reasons.join(', ')}` : '';
}

function roomText({ used, total, limit, lowered = {} }: Untold<RoomData>): string {
  const text = `${used} of ${counted(total)} used`;
  return total < limit ? `${text} · limit ${limit}${loweredText(lowered)}` : text;
}

function agentText({ now, start, why }: Untold<RoomAgent>): string {
  return [
    now === start ? counted(now) : `${counted(now)}, ${start} at the start`,
    why && `last change: ${CHANGED[why]}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function waitText({ points, reason }: Untold<RoomWait>): string {
  return `needs ${counted(points)}${reason ? `: ${reason}` : ''}`;
}

function whose({ agent, check }: Pick<RoomCommand, 'agent' | 'check'>): string {
  if (check === 'commit') return 'check before the commit';
  if (check) return agent ? `apply check of ${agent.name}` : 'apply check';
  return agent?.name ?? 'the session';
}

function commandText(command: Untold<RoomCommand>): string {
  const { points, state, reason } = command;
  const doing = state === 'waiting' && reason ? `${state}: ${reason}` : state;
  return [whose(command), counted(points), doing].join(' · ');
}

export function forceCommandQuestion(
  command: Pick<RoomCommand, 'agent' | 'check' | 'points'>,
  reason: string,
): string {
  const what = command.check ? `the ${whose(command)}` : `this command of ${whose(command)}`;
  return `Start ${what} now? It waits for room (${counted(command.points)}): ${reason}. Starting it without room can overload this computer.`;
}

/** The room with each of its parts in words. */
export function roomView(data: RoomData): RoomView {
  return {
    ...data,
    text: roomText(data),
    agents: data.agents.map((one) => ({ ...one, text: agentText(one) })),
    waits: data.waits.map((one) => ({ ...one, text: waitText(one) })),
    commands: data.commands.map((one) => ({ ...one, text: commandText(one) })),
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
