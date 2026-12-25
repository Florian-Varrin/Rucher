import { renderSpecMap, SPEC_MAP_MAX_CHARS, specMapText } from '@rucher/render';
import type { Carnet } from './carnet.ts';

/**
 * The map of the specs a session, or one of its agents, is given, in `room` characters at most;
 * undefined without any.
 */
export function specMap(
  carnet: Carnet,
  session: string,
  agent?: string,
  room = SPEC_MAP_MAX_CHARS,
): string | undefined {
  try {
    if (!carnet.specs.folders(session, { agent }).length) return undefined;
    const max = Math.min(room, SPEC_MAP_MAX_CHARS);
    const map = renderSpecMap(carnet.specs.read(session, { agent }), { agent, max });
    if (map.length <= max) return map;
    return within(
      room,
      'Attached specs: their map does not fit here. `spec_read` of an unknown ref lists their entries.',
    );
  } catch (error) {
    // Neither a brief nor a session start fails for a spec.
    const message = error instanceof Error ? error.message : String(error);
    return within(room, `Attached specs cannot be read: ${specMapText(message)}`);
  }
}

function within(room: number, line: string): string | undefined {
  return line.length <= room ? line : undefined;
}

export function hasSpecs(carnet: Carnet, session: string, agent: string): boolean {
  try {
    return carnet.specs.folders(session, { agent }).length > 0;
  } catch {
    // Declared but unreadable: the brief says why.
    return true;
  }
}
