import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_FILE } from './load.ts';

export const LAST_VALID_DIRECTORY = 'config';

export function lastValidGlobalPath(stateFolder: string): string {
  return join(stateFolder, LAST_VALID_DIRECTORY, CONFIG_FILE);
}

export function lastValidWorkspacePath(stateFolder: string, name: string): string {
  return join(stateFolder, LAST_VALID_DIRECTORY, 'workspaces', name, 'workspace.json');
}

export function readLastValid(path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}
