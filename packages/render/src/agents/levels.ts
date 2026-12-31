import type { LevelDescription } from '@rucher/protocol';

/** The levels whoever launches an agent or plans a step chooses from. */
export function levelsText(levels: readonly LevelDescription[]): string {
  return [
    'The level of an agent is the load it puts on this computer, without the heavy commands it runs through `rucher run`, which count apart:',
    ...levels.map(({ level, description }) => `${level}. ${description}`),
  ].join('\n');
}
