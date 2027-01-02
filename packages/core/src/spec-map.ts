import { specDocument } from '@rucher/config';
import { renderSpecMap, SPEC_MAP_MAX_CHARS, specMapText, type SpecMapFolder } from '@rucher/render';
import type { Carnet } from './carnet.ts';
import { readInside, type ReadSpecFolder } from './specs.ts';

function withDepths(folders: readonly ReadSpecFolder[]): SpecMapFolder[] {
  return folders.map((folder) => {
    if (!folder.index) return folder;
    const depths: Record<string, number> = {};
    for (const entry of folder.index.entries) {
      let document;
      try {
        document = specDocument(readInside(folder.path, entry.path));
      } catch {
        continue;
      }
      for (const section of entry.sections) {
        const found = document.section(section.title);
        const heading = found
          ? document.headings.find((one) => one.title === found.heading)
          : undefined;
        if (heading) depths[`${entry.id}#${section.title}`] = heading.level;
      }
    }
    return { ...folder, depths };
  });
}

/**
 * The map of the specs a session, or one of its agents, is given, in `room` characters at most;
 * undefined without any.
 */
export function specMap(
  carnet: Carnet,
  session: string,
  agent?: string,
  room = SPEC_MAP_MAX_CHARS,
  specs = carnet.specs.open(session, { agent }),
  keep: readonly string[] = [],
): string | undefined {
  try {
    if (!specs.folders().length) return undefined;
    const max = Math.min(room, SPEC_MAP_MAX_CHARS);
    const folders = specs.read();
    let map = renderSpecMap(folders, { agent, max, keep });
    if (map.includes(' left out;')) map = renderSpecMap(withDepths(folders), { agent, max, keep });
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
