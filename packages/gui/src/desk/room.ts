import type { RoomCommand, RoomView } from '@rucher/protocol';

export function pointsOf(
  room: RoomView | undefined,
  agent: number,
): { count: string; text: string } | undefined {
  const held = room?.agents.find(({ id }) => id === agent);
  if (!held) return undefined;
  return { count: `${held.now} ${held.now === 1 ? 'point' : 'points'}`, text: held.text };
}

export function waitOf(room: RoomView | undefined, agent: number): string | undefined {
  return room?.waits.find(({ id }) => id === agent)?.text;
}

// Under a minute, the time tells nothing.
function lasted(since: string, now: number): string | undefined {
  const minutes = Math.floor((now - Date.parse(since)) / 60_000);
  if (minutes < 1) return undefined;
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Whose a heavy command is, its points, its state and for how long, as seen from a session. */
export function commandState(command: RoomCommand, session: string, now: number): string {
  const { id, name } = command.session;
  return [
    id === session ? undefined : (name ?? id.slice(0, 8)),
    command.text,
    lasted(command.since, now),
  ]
    .filter(Boolean)
    .join(' · ');
}
