import { ROOM_FULL } from '@rucher/render';
import { plainDecider, type RoomChoices, type RoomState, type Waiting } from './room.ts';

const OLDER_COMMAND = 'an older heavy command waits for its room';
const COMMAND_FIRST = 'a heavy command goes first';

export interface PointsWaiting extends Waiting {
  // A heavy command, not an agent.
  command?: boolean;
}

export interface PointsState extends Omit<RoomState, 'free' | 'waiting'> {
  // What the room offers now.
  total: number;
  // Points of the running agents and heavy commands, without a paused agent and its command;
  // may be over the total.
  held: number;
  // How many heavy commands run, without those of paused agents: one that cannot end would
  // hold back the agent it waits for.
  commands: number;
  // Agents in the order they asked.
  waiting: readonly PointsWaiting[];
}

/** What chooses who starts: the single place to put another decider. */
export type Decider = (state: PointsState) => RoomChoices;

/** Who starts: heavy commands, then paused agents, then new ones. */
export const pointsDecider: Decider = (state) => {
  const { total, held, close, waiting } = state;
  const choices: RoomChoices = { start: [], held: new Map() };
  let free = total - held;
  let running = state.commands;
  let blocked = false;
  const commands = waiting.filter((one) => one.command).sort((a, b) => a.since - b.since);
  for (const { key, cost } of commands) {
    if (close) choices.held.set(key, close);
    else if (blocked) choices.held.set(key, OLDER_COMMAND);
    // With none running, waiting for agents that may wait for this one could last forever.
    else if (running > 0 && cost > free) {
      choices.held.set(key, ROOM_FULL);
      blocked = true;
    } else {
      free -= cost;
      running += 1;
      choices.start.push(key);
    }
  }
  // An agent larger than the total fits once nothing else is held.
  const agents = waiting
    .filter((one) => !one.command)
    .map((one) => ({ ...one, cost: Math.min(one.cost, total) }));
  if (blocked) {
    for (const { key } of agents) choices.held.set(key, COMMAND_FIRST);
    return choices;
  }
  const rest = plainDecider({ ...state, free, waiting: agents });
  return {
    start: [...choices.start, ...rest.start],
    held: new Map([...choices.held, ...rest.held]),
  };
};
