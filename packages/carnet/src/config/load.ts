import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CarnetError } from '../errors.ts';
import { rucherPaths } from '../paths.ts';
import { parseConfig, type Source } from './schema.ts';

export const CONFIG_FILE = 'config.json';

export function globalConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(rucherPaths(env).config, CONFIG_FILE);
}

export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new CarnetError(
      'CONFIG_INVALID',
      `${path}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function loadGlobalConfig(env: NodeJS.ProcessEnv = process.env): Source {
  const path = globalConfigPath(env);
  return existsSync(path) ? parseConfig(readJson(path), path) : new Map();
}

const WORKSPACE_KEYS = ['name', 'repos', 'hosts', 'backends'];

/** The config keys of a workspace.json; any other key besides the workspace's own is refused. */
export function workspaceConfig(file: Record<string, unknown>, origin: string): Source {
  const picked = Object.fromEntries(
    Object.entries(file).filter(([key]) => !WORKSPACE_KEYS.includes(key)),
  );
  return parseConfig(picked, origin);
}
