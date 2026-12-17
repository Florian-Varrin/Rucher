import { RucherError } from '@rucher/protocol';
import { existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expandHome, removeInside, sandboxesDirectory, strictlyInside } from '@rucher/system';
import type { Workspace } from './workspace/workspace.ts';

// A sandbox lives only in the run directory's sandboxes folder, so removing it can never reach
// a repo or the human's files.
export function resolveSandbox(workspace: Workspace | null, path: string): string {
  if (!workspace) {
    throw new RucherError('INVALID_SANDBOX', 'A sandbox needs a workspace: none is resolved');
  }
  const root = sandboxesDirectory(workspace);
  const resolved = resolve(workspace.runDirectory, expandHome(path));
  if (!strictlyInside(resolved, root)) {
    throw new RucherError(
      'INVALID_SANDBOX',
      `${path} is not a folder under ${root}: a sandbox lives in the workspace's sandboxes folder`,
    );
  }
  if (existsSync(resolved)) {
    if (!lstatSync(resolved).isDirectory() || readdirSync(resolved).length > 0) {
      throw new RucherError('INVALID_SANDBOX', `${resolved} already exists and is not empty`);
    }
  }
  return resolved;
}

export function createSandbox(path: string): void {
  mkdirSync(path, { recursive: true });
}

export function removeSandbox(workspace: Workspace | null, path: string | null): boolean {
  if (!workspace || !path) return false;
  return removeInside(sandboxesDirectory(workspace), path);
}
