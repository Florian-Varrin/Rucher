import { join, relative, resolve } from 'node:path';

export interface WorkspaceRepo {
  path: string;
  name: string;
}

export interface Workspace {
  name: string;
  definition: string;
  runDirectory: string;
  repos: WorkspaceRepo[];
  harnesses: Record<string, { settings?: Record<string, unknown> }>;
  config: Map<string, unknown>;
  /** `specs` of workspace.json as written, checked by whoever reads the specs. */
  specs?: unknown;
  /** Why the live file cannot be used as written. */
  configProblem?: string | undefined;
  /** The last valid file is in use while the live one is broken. */
  configHeld?: boolean | undefined;
}

export function isInside(directory: string, path: string): boolean {
  const relativePath = relative(directory, path);
  return (
    relativePath === '' ||
    (!relativePath.startsWith('..') && !resolve(relativePath).startsWith(relativePath))
  );
}

function repoOf(workspace: Workspace | null, path: string): WorkspaceRepo | undefined {
  const absolutePath = resolve(path);
  return workspace?.repos.find((repo) => isInside(repo.path, absolutePath));
}

export function repoNameFor(workspace: Workspace | null, path: string | undefined): string | null {
  return path ? (repoOf(workspace, path)?.name ?? null) : null;
}

export function repoPathFor(
  workspace: Workspace | null,
  path: string | undefined | null,
): string | null {
  if (!path) return null;
  const repo = repoOf(workspace, path);
  if (!repo) return null;
  const relativePath = relative(repo.path, resolve(path));
  return relativePath ? join(repo.name, relativePath) : repo.name;
}
