import { RucherError } from '@rucher/protocol';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { machineProblems } from './machine.ts';
import {
  HARNESS_ELSEWHERE,
  MACHINE_ELSEWHERE,
  obsoleteKeys,
  obsoleteMessage,
  parseConfig,
  type Source,
} from './schema.ts';

export const CONFIG_FILE = 'config.json';

export function globalConfigPath(userFolder: string): string {
  return join(userFolder, CONFIG_FILE);
}

export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new RucherError(
      'CONFIG_INVALID',
      `${path}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function loadGlobalConfig(userFolder: string): Source {
  const path = globalConfigPath(userFolder);
  if (!existsSync(path)) return new Map();
  const source = parseConfig(readJson(path), path);
  const problems = machineProblems(source);
  if (problems.length) {
    throw new RucherError('CONFIG_INVALID', `${path}: ${problems.join('; ')}`);
  }
  return source;
}

const WORKSPACE_KEYS = ['name', 'repos', 'harnesses', 'specs'];

/** The config keys of a workspace.json; any other key besides the workspace's own is refused. */
export function workspaceConfig(file: Record<string, unknown>, origin: string): Source {
  const picked = Object.fromEntries(
    Object.entries(file).filter(([key]) => !WORKSPACE_KEYS.includes(key)),
  );
  if ('machine' in picked) {
    throw new RucherError('CONFIG_INVALID', `${origin}: ${MACHINE_ELSEWHERE}`);
  }
  if ('harness' in picked) {
    throw new RucherError('CONFIG_INVALID', `${origin}: ${HARNESS_ELSEWHERE}`);
  }
  return parseConfig(picked, origin);
}

/** The obsolete keys of config files, one warning each; a file that cannot be read is left to the load. */
export function obsoleteFileWarnings(paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    if (!existsSync(path)) return [];
    try {
      return obsoleteKeys(readJson(path)).map((key) => obsoleteMessage(path, key));
    } catch {
      return [];
    }
  });
}
