import type { RoomCommand, RoomHeavy, RoomView } from '@rucher/protocol';

export function agentRoom(
  room: RoomView | undefined,
  agent: number,
): { heavy?: RoomHeavy | undefined; wait?: string | undefined } {
  const wait = room?.waits.find(({ id }) => id === agent);
  const held = room?.agents.find(({ id }) => id === agent);
  return { heavy: held?.heavy ?? wait?.heavy, wait: wait?.text };
}

// Under a minute, the time tells nothing.
function lasted(since: string, now: number): string | undefined {
  const minutes = Math.floor((now - Date.parse(since)) / 60_000);
  if (minutes < 1) return undefined;
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Whether a heavy command runs or waits, and for how long. */
export function commandState({ state, since }: RoomCommand, now: number): string {
  return [state, lasted(since, now)].filter(Boolean).join(', ');
}
