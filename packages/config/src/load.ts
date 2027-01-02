import { RucherError } from '@rucher/protocol';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jsonProblem } from './json.ts';
import { lastValidGlobalPath, readLastValid } from './last-valid.ts';
import { machineProblems } from './machine.ts';
import {
  HARNESS_ELSEWHERE,
  MACHINE_ELSEWHERE,
  obsoleteKeys,
  obsoleteMessage,
  oldCompactAbove,
  oldCompactAboveMessage,
  parseConfig,
  type Source,
} from './schema.ts';

export const CONFIG_FILE = 'config.json';

export function globalConfigPath(userFolder: string): string {
  return join(userFolder, CONFIG_FILE);
}

export function readJson(path: string): unknown {
  const text = readFileSync(path, 'utf8');
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new RucherError('CONFIG_INVALID', jsonProblem(path, text, error).message);
  }
}

export interface GlobalConfigRead {
  source: Source;
  text?: string | undefined;
  problem?: string | undefined;
  line?: number | null | undefined;
  held?: boolean | undefined;
}

export function parseGlobalText(text: string, path: string): Source {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new RucherError('CONFIG_INVALID', jsonProblem(path, text, error).message);
  }
  const source = parseConfig(value, path);
  const problems = machineProblems(source);
  if (problems.length) {
    throw new RucherError('CONFIG_INVALID', `${path}: ${problems.join('; ')}`);
  }
  return source;
}

export function inspectGlobalConfig(userFolder: string): GlobalConfigRead {
  const path = globalConfigPath(userFolder);
  if (!existsSync(path)) return { source: new Map() };
  const text = readFileSync(path, 'utf8');
  try {
    return { source: parseGlobalText(text, path), text };
  } catch (error) {
    if (!(error instanceof RucherError)) throw error;
    const line = /invalid JSON at line (\d+)/.exec(error.message);
    return {
      source: new Map(),
      text,
      problem: error.message,
      line: line ? Number(line[1]) : null,
    };
  }
}

export function loadGlobalConfig(userFolder: string, stateFolder?: string): Source {
  const live = inspectGlobalConfig(userFolder);
  if (!live.problem) return live.source;
  if (stateFolder) {
    const kept = readLastValid(lastValidGlobalPath(stateFolder));
    if (kept !== undefined) {
      try {
        return parseGlobalText(kept, lastValidGlobalPath(stateFolder));
      } catch {
        // A copy that no longer parses is ignored: the live error stands.
      }
    }
  }
  throw new RucherError('CONFIG_INVALID', live.problem);
}

const WORKSPACE_KEYS = ['name', 'repos', 'harnesses', 'specs', 'hosts', 'backends'];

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
      const json = readJson(path);
      const old = oldCompactAbove(json);
      return [
        ...obsoleteKeys(json).map((key) => obsoleteMessage(path, key)),
        ...(old === undefined ? [] : [oldCompactAboveMessage(path, old)]),
      ];
    } catch {
      return [];
    }
  });
}
