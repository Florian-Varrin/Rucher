import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { CarnetError } from './errors.ts';
import { sandboxesDirectory } from './paths.ts';
import type { Workspace } from './workspace/workspace.ts';

function strictlyInside(path: string, folder: string): boolean {
  const rest = relative(folder, path);
  return rest !== '' && !rest.startsWith('..') && !isAbsolute(rest);
}

// A sandbox lives only in the run directory's sandboxes folder, so removing it can never reach
// a repo or the human's files.
export function resolveSandbox(workspace: Workspace | null, path: string): string {
  if (!workspace) {
    throw new CarnetError('INVALID_SANDBOX', 'A sandbox needs a workspace: none is resolved');
  }
  const root = sandboxesDirectory(workspace);
  const expanded = path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
  const resolved = resolve(workspace.runDirectory, expanded);
  if (!strictlyInside(resolved, root)) {
    throw new CarnetError(
      'INVALID_SANDBOX',
      `${path} is not a folder under ${root}: a sandbox lives in the workspace's sandboxes folder`,
    );
  }
  if (existsSync(resolved)) {
    if (!lstatSync(resolved).isDirectory() || readdirSync(resolved).length > 0) {
      throw new CarnetError('INVALID_SANDBOX', `${resolved} already exists and is not empty`);
    }
  }
  return resolved;
}

export function sandboxRemovedSuffix(removed: boolean): string {
  return removed ? ', sandbox removed' : '';
}

export function createSandbox(path: string): void {
  mkdirSync(path, { recursive: true });
}

export function removeSandbox(workspace: Workspace | null, path: string | null): boolean {
  if (!workspace || !path) return false;
  const resolved = resolve(path);
  if (!strictlyInside(resolved, sandboxesDirectory(workspace)) || !existsSync(resolved)) {
    return false;
  }
  rmSync(resolved, { recursive: true, force: true });
  return true;
}
