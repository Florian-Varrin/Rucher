import { levelDescriptions } from '@rucher/config';
import { type LevelDescription, RucherError } from '@rucher/protocol';
import { levelsText } from '@rucher/render';
import { globalConfig } from './config.ts';

// A broken config file is reported where it is loaded on purpose: the defaults stand in here.
export function configuredLevels(env: NodeJS.ProcessEnv): LevelDescription[] {
  try {
    return levelDescriptions(globalConfig(env));
  } catch (error) {
    if (!(error instanceof RucherError)) throw error;
    return levelDescriptions(new Map());
  }
}

export function levelsRule(env: NodeJS.ProcessEnv): string {
  return levelsText(configuredLevels(env));
}
