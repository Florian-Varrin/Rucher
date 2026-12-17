import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { workspaceConfig } from '../config/load.ts';
import type { ConfigFile, Source } from '../config/schema.ts';
import { CarnetError } from '../errors.ts';
import { DEFAULT_HOST } from '../hosts/host.ts';
import { defaultRunDirectory, workspacesDirectory, workspaceDefinition } from '../paths.ts';

export interface WorkspaceRepo {
  path: string;
  name: string;
}

export interface Workspace {
  name: string;
  definition: string;
  runDirectory: string;
  repos: WorkspaceRepo[];
  hosts: Record<string, { settings?: Record<string, unknown> }>;
  config: Source;
  /** Why the config keys of workspace.json were ignored; they are then empty. */
  configProblem?: string | undefined;
}

export interface WorkspaceFile extends ConfigFile {
  name?: string | undefined;
  repos?: { path: string; name?: string | undefined }[] | undefined;
  hosts?: Workspace['hosts'] | undefined;
  /** Former name of hosts, still read. */
  backends?: Workspace['hosts'] | undefined;
}

export const WORKSPACE_FILE = 'workspace.json';
export const INSTRUCTIONS_FILE = 'CLAUDE.md';
export const AGENTS_FILE = 'AGENTS.md';
export const REPO_INSTRUCTIONS_DIRECTORY = 'repos';
const WORKSPACE_NAME = /^[a-z0-9-]+$/;

export function isWorkspaceName(name: string): boolean {
  return WORKSPACE_NAME.test(name);
}

function requireWorkspaceName(name: string): void {
  if (!isWorkspaceName(name)) {
    throw new CarnetError(
      'WORKSPACE_NAME_INVALID',
      `Invalid workspace name ${JSON.stringify(name)}: use lowercase letters, digits and dashes`,
    );
  }
}

export function expandHome(path: string, env: NodeJS.ProcessEnv = process.env): string {
  if (path !== '~' && !path.startsWith('~/')) return path;
  return join(env.HOME || homedir(), path.slice(1));
}

function workspaceFilePath(name: string, env?: NodeJS.ProcessEnv): string {
  return join(workspaceDefinition(name, env), WORKSPACE_FILE);
}

export function workspaceExists(name: string, env?: NodeJS.ProcessEnv): boolean {
  return isWorkspaceName(name) && existsSync(workspaceFilePath(name, env));
}

function readWorkspaceFile(name: string, env?: NodeJS.ProcessEnv): WorkspaceFile {
  if (!workspaceExists(name, env)) {
    throw new CarnetError(
      'WORKSPACE_NOT_FOUND',
      `No workspace named ${name}: see "rucher ws list"`,
    );
  }
  return JSON.parse(readFileSync(workspaceFilePath(name, env), 'utf8')) as WorkspaceFile;
}

export function workspaceFileHosts(file: WorkspaceFile): Workspace['hosts'] {
  return file.hosts ?? file.backends ?? {};
}

/** Writes hosts under its current name, so an older backends key moves on the next write. */
export function serializeWorkspaceFile(file: WorkspaceFile): string {
  const { backends: _backends, ...rest } = file;
  return `${JSON.stringify({ ...rest, hosts: workspaceFileHosts(file) }, null, 2)}\n`;
}

function writeWorkspaceFile(name: string, file: WorkspaceFile, env?: NodeJS.ProcessEnv): void {
  const path = workspaceFilePath(name, env);
  writeFileSync(path, serializeWorkspaceFile(file));
  for (const key of loaded.keys()) if (key.startsWith(`${path}\n`)) loaded.delete(key);
}

// Hooks of every session load workspaces, so a bad config key must not take the workspace down.
function tolerantConfig(
  file: WorkspaceFile,
  origin: string,
): Pick<Workspace, 'config' | 'configProblem'> {
  try {
    return { config: workspaceConfig({ ...file }, origin) };
  } catch (error) {
    if (!(error instanceof CarnetError)) throw error;
    return { config: new Map(), configProblem: error.message };
  }
}

const LOADED_SIZE = 64;
const loaded = new Map<string, { stamp: string; workspace: Workspace }>();

/** Kept until workspace.json changes. */
export function loadWorkspace(name: string, env: NodeJS.ProcessEnv = process.env): Workspace {
  const path = workspaceFilePath(name, env);
  const stat = isWorkspaceName(name) ? statSync(path, { throwIfNoEntry: false }) : undefined;
  const key = [path, defaultRunDirectory(name, env), env.HOME ?? ''].join('\n');
  const stamp = stat ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : '';
  const cached = loaded.get(key);
  loaded.delete(key);
  if (stat && cached?.stamp === stamp) {
    loaded.set(key, cached);
    return cached.workspace;
  }
  const workspace = readWorkspace(name, env);
  loaded.set(key, { stamp, workspace });
  if (loaded.size > LOADED_SIZE) loaded.delete(loaded.keys().next().value!);
  return workspace;
}

function readWorkspace(name: string, env: NodeJS.ProcessEnv): Workspace {
  const file = readWorkspaceFile(name, env);
  return {
    name,
    definition: workspaceDefinition(name, env),
    runDirectory: defaultRunDirectory(name, env),
    repos: (file.repos ?? []).map((repo) => {
      const path = resolve(expandHome(repo.path, env));
      return { path, name: repo.name ?? basename(path) };
    }),
    hosts: workspaceFileHosts(file),
    ...tolerantConfig(file, workspaceFilePath(name, env)),
  };
}

/** The workspace config where it decides something: an ignored invalid config is refused there. */
export function usableWorkspaceConfig(workspace: Workspace | null | undefined): Source | undefined {
  if (workspace?.configProblem) throw new CarnetError('CONFIG_INVALID', workspace.configProblem);
  return workspace?.config;
}

// An unreadable workspace.json must not take the hooks down, the fork guard above all.
export function loadableWorkspace(name: string, env: NodeJS.ProcessEnv): Workspace | undefined {
  try {
    return loadWorkspace(name, env);
  } catch {
    return undefined;
  }
}

export function listWorkspaces(env: NodeJS.ProcessEnv = process.env): Workspace[] {
  const directory = workspacesDirectory(env);
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => workspaceExists(name, env))
    .sort()
    .map((name) => loadableWorkspace(name, env))
    .filter((workspace): workspace is Workspace => workspace !== undefined);
}

export function workspaceHosts(workspace: Workspace): string[] {
  const hosts = Object.keys(workspace.hosts);
  return hosts.length ? hosts : [DEFAULT_HOST];
}

function checkedRepo(path: string, env?: NodeJS.ProcessEnv): string {
  const absolute = resolve(expandHome(path, env));
  if (!existsSync(absolute))
    throw new CarnetError('REPO_NOT_FOUND', `Repo path does not exist: ${absolute}`);
  return absolute;
}

// Notes reference repos by name, so two repos cannot share one.
function requireDistinctNames(workspace: string, repos: readonly WorkspaceRepo[]): void {
  const names = repos.map((repo) => repo.name);
  const shared = names.find((name, index) => names.indexOf(name) !== index);
  if (shared) {
    throw new CarnetError(
      'REPO_NAME_TAKEN',
      `${workspace} would have two repos named ${shared}: give them distinct names`,
    );
  }
}

export interface CreateWorkspaceOptions {
  repos?: readonly string[] | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

export function createWorkspace(name: string, options: CreateWorkspaceOptions = {}): Workspace {
  const { env } = options;
  requireWorkspaceName(name);
  if (workspaceExists(name, env))
    throw new CarnetError('WORKSPACE_EXISTS', `Workspace ${name} already exists`);
  const paths = [...new Set((options.repos ?? []).map((repo) => checkedRepo(repo, env)))];
  const repos = paths.map((path) => ({ path, name: basename(path) }));
  requireDistinctNames(name, repos);
  const definition = workspaceDefinition(name, env);
  const runDirectory = defaultRunDirectory(name, env);
  mkdirSync(definition, { recursive: true });
  mkdirSync(runDirectory, { recursive: true });
  writeWorkspaceFile(name, { name, repos, hosts: {} }, env);
  const instructions = join(definition, AGENTS_FILE);
  if (!existsSync(instructions)) writeFileSync(instructions, '');
  return loadWorkspace(name, env);
}

// CLAUDE.md is the legacy name, kept until migrateInstructions renames it.
export function definitionInstructions(workspace: Workspace): string {
  const legacy = existsSync(join(workspace.definition, INSTRUCTIONS_FILE));
  if (legacy && existsSync(join(workspace.definition, AGENTS_FILE))) {
    throw new CarnetError(
      'WORKSPACE_INSTRUCTIONS_CONFLICT',
      `Workspace ${workspace.name} has both ${AGENTS_FILE} and ${INSTRUCTIONS_FILE} in ${workspace.definition}: remove ${INSTRUCTIONS_FILE}`,
    );
  }
  return legacy ? INSTRUCTIONS_FILE : AGENTS_FILE;
}

export function migrateInstructions(workspace: Workspace): boolean {
  if (definitionInstructions(workspace) !== INSTRUCTIONS_FILE) return false;
  renameSync(
    join(workspace.definition, INSTRUCTIONS_FILE),
    join(workspace.definition, AGENTS_FILE),
  );
  return true;
}

export function repoInstructionsPath(workspace: Workspace, repoName: string): string {
  return join(workspace.definition, REPO_INSTRUCTIONS_DIRECTORY, `${repoName}.md`);
}

export interface RepoInstructionsFile {
  repo: string;
  path: string;
  // No repo of the workspace has this name any more.
  orphan: boolean;
}

export function repoInstructionFiles(workspace: Workspace): RepoInstructionsFile[] {
  const directory = join(workspace.definition, REPO_INSTRUCTIONS_DIRECTORY);
  if (!existsSync(directory)) return [];
  const names = new Set(workspace.repos.map((repo) => repo.name));
  return readdirSync(directory, { withFileTypes: true })
    .filter((item) => item.isFile() && item.name.endsWith('.md'))
    .map((item) => {
      const repo = item.name.slice(0, -'.md'.length);
      return { repo, path: join(directory, item.name), orphan: !names.has(repo) };
    })
    .sort((a, b) => a.repo.localeCompare(b.repo));
}

export function addWorkspaceRepo(name: string, repo: string, env?: NodeJS.ProcessEnv): Workspace {
  const file = readWorkspaceFile(name, env);
  const workspace = loadWorkspace(name, env);
  const path = checkedRepo(repo, env);
  if (workspace.repos.some((existing) => existing.path === path)) return workspace;
  requireDistinctNames(name, [...workspace.repos, { path, name: basename(path) }]);
  writeWorkspaceFile(
    name,
    { ...file, repos: [...(file.repos ?? []), { path, name: basename(path) }] },
    env,
  );
  return loadWorkspace(name, env);
}

export function removeWorkspaceRepo(
  name: string,
  repo: string,
  env?: NodeJS.ProcessEnv,
): Workspace {
  const file = readWorkspaceFile(name, env);
  const workspace = loadWorkspace(name, env);
  const path = resolve(expandHome(repo, env));
  const index = workspace.repos.findIndex(
    (existing) => existing.path === path || existing.name === repo,
  );
  if (index === -1) throw new CarnetError('REPO_NOT_FOUND', `${repo} is not a repo of ${name}`);
  writeWorkspaceFile(
    name,
    { ...file, repos: (file.repos ?? []).filter((_, position) => position !== index) },
    env,
  );
  return loadWorkspace(name, env);
}

export interface DropWorkspaceOptions {
  purge?: boolean | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

export function dropWorkspace(name: string, options: DropWorkspaceOptions = {}): Workspace {
  const workspace = loadWorkspace(name, options.env);
  rmSync(workspace.definition, { recursive: true, force: true });
  if (options.purge) rmSync(workspace.runDirectory, { recursive: true, force: true });
  return workspace;
}
