import { RucherError } from '@rucher/protocol';
import type { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { allInterfaces } from '../harnesses/registry.ts';
import { sessionWorkspaceName } from '@rucher/carnet';
import { workspaceExists, listWorkspaces, loadableWorkspace, loadWorkspace } from './workspace.ts';
import { isInside, type Workspace } from '@rucher/carnet';

export type { Workspace, WorkspaceRepo } from '@rucher/carnet';
export { isInside, repoNameFor, repoPathFor } from '@rucher/carnet';

export type WorkspaceOrigin = 'session' | 'option' | 'env' | 'run-directory' | 'none';

export interface WorkspaceResolution {
  workspace: Workspace | null;
  origin: WorkspaceOrigin;
}

export interface ResolveWorkspaceOptions {
  db?: DatabaseSync | undefined;
  sessionId?: string | undefined;
  workspace?: string | undefined;
  cwd?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  // A named workspace whose file can't be read resolves to null instead of throwing.
  tolerant?: boolean | undefined;
}

function namedWorkspace(name: string, env: NodeJS.ProcessEnv, tolerant: boolean): Workspace | null {
  if (!workspaceExists(name, env)) {
    throw new RucherError(
      'WORKSPACE_NOT_FOUND',
      `No workspace named ${name}: see "rucher ws list"`,
    );
  }
  return tolerant ? (loadableWorkspace(name, env) ?? null) : loadWorkspace(name, env);
}

function byRunDirectory(
  workspaces: readonly Workspace[],
  directories: readonly string[],
): Workspace | undefined {
  return workspaces.find((workspace) =>
    directories.some((directory) => isInside(workspace.runDirectory, directory)),
  );
}

export function resolveWorkspace({
  db,
  sessionId,
  workspace,
  cwd = process.cwd(),
  env = process.env,
  tolerant = false,
}: ResolveWorkspaceOptions = {}): WorkspaceResolution {
  if (db && sessionId) {
    const name = sessionWorkspaceName(db, sessionId);
    if (name !== undefined && workspaceExists(name, env)) {
      return { workspace: loadableWorkspace(name, env) ?? null, origin: 'session' };
    }
  }
  if (workspace) return { workspace: namedWorkspace(workspace, env, tolerant), origin: 'option' };
  if (env.RUCHER_WS) {
    return { workspace: namedWorkspace(env.RUCHER_WS, env, tolerant), origin: 'env' };
  }
  const projectDirectories = allInterfaces()
    .map((harness) => harness.hooks?.projectDirectory(env))
    .filter((directory): directory is string => directory !== undefined);
  const directories = [resolve(cwd), ...projectDirectories.map((directory) => resolve(directory))];
  const runDirectoryWorkspace = byRunDirectory(listWorkspaces(env), directories);
  if (runDirectoryWorkspace) return { workspace: runDirectoryWorkspace, origin: 'run-directory' };
  return { workspace: null, origin: 'none' };
}

export function workspaceLabel(workspace: Workspace | null): string {
  return workspace?.name ?? 'no workspace';
}

export function requireWorkspace(workspace: Workspace | null): Workspace {
  if (workspace) return workspace;
  throw new RucherError(
    'NO_WORKSPACE',
    "No Rucher workspace here: pass --ws <name>, or run this from a workspace's run directory",
  );
}
