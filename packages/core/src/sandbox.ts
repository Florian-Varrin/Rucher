import { RucherError } from '@rucher/protocol';
import { join, resolve } from 'node:path';
import {
  exists,
  expandHome,
  lstat,
  mkdir,
  readdir,
  removeInside,
  sandboxesDirectory,
  strictlyInside,
} from '@rucher/system';
import { folderName } from './notes.ts';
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
  if (exists(resolved)) {
    if (!lstat(resolved).isDirectory() || readdir(resolved).length > 0) {
      throw new RucherError('INVALID_SANDBOX', `${resolved} already exists and is not empty`);
    }
  }
  return resolved;
}

// A new folder named after the agent, to be checked like a given one.
export function freeSandbox(workspace: Workspace | null, name: string): string {
  const folder = folderName(name);
  let free = folder;
  for (let n = 2; workspace && exists(join(sandboxesDirectory(workspace), free)); n += 1) {
    free = `${folder}-${n}`;
  }
  return join('sandboxes', free);
}

export function createSandbox(path: string): void {
  mkdir(path, { recursive: true });
}

export function removeSandbox(workspace: Workspace | null, path: string | null): boolean {
  if (!workspace || !path) return false;
  return removeInside(sandboxesDirectory(workspace), path);
}
