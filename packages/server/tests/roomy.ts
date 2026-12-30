import { type Decider, plainDecider, ROOM_FULL } from '@rucher/core';

// Whatever the computer running the tests holds, everything has room.
export const roomy: Decider = (state) =>
  plainDecider({ ...state, free: Number.POSITIVE_INFINITY, close: undefined });

// Room for everything, or for nothing while `full`.
export function toggled() {
  const room: { full: boolean; decider: Decider } = {
    full: false,
    decider: (state) =>
      room.full
        ? { start: [], held: new Map(state.waiting.map(({ key }) => [key, ROOM_FULL])) }
        : roomy(state),
  };
  return room;
}
