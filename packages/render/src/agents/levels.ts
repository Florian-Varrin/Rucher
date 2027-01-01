import { LEVEL_WORDS, type Level, type LevelDescription } from '@rucher/protocol';

const ROOM = 'Sets the room it needs to start. After that, its real use counts.';

export const LOAD_LABEL = 'Load';

export const loadChoiceLabel = (level: Level): string =>
  LEVEL_WORDS[level].replace(/^./, (first) => first.toUpperCase());

export const loadExplanation = ({ description }: LevelDescription): string =>
  `${description} ${ROOM}`;

// A default description starts with its own word.
const afterWord = ({ level, description }: LevelDescription): string =>
  description.replace(new RegExp(`^${LEVEL_WORDS[level]}\\s*:\\s*`, 'i'), '');

/** The loads whoever launches an agent or plans a step chooses from. */
export function levelsText(levels: readonly LevelDescription[]): string {
  return [
    'The load of an agent is what it puts on this computer, without the heavy commands it runs through `rucher run`, which count apart. Give it as `load`:',
    ...levels.map((one) => `- ${LEVEL_WORDS[one.level]}: ${afterWord(one)}`),
  ].join('\n');
}
