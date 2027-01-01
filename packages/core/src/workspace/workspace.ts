import { DEFAULT_HARNESS, RucherError } from '@rucher/protocol';
import { basename, dirname, join, resolve } from 'node:path';
import { harnessNotesFile } from '../context-files.ts';
import { jsonProblem, workspaceConfig } from '@rucher/config';
import { dropWorkspaceOriginals } from '../definition-files.ts';
import { keepValidWorkspace, lastValidWorkspaceText, profileProblem } from '../config-store.ts';
import type { ConfigFile } from '@rucher/config';
import type { Workspace, WorkspaceRepo } from '@rucher/carnet';
import { type Interface, interfacesOfHarness } from '../harnesses/registry.ts';
import {
  defaultRunDirectory,
  exists,
  expandHome,
  mkdir,
  readdir,
  readdirEntries,
  readFile,
  realPath,
  rename,
  rm,
  stat as statPath,
  workspacesDirectory,
  workspaceDefinition,
  writeFile,
  writeFileAtomic,
} from '@rucher/system';

export interface WorkspaceFile extends ConfigFile {
  name?: string | undefined;
  repos?: { path: string; name?: string | undefined }[] | undefined;
  harnesses?: Workspace['harnesses'] | undefined;
  specs?: unknown;
}

export type { Workspace, WorkspaceRepo } from '@rucher/carnet';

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
    throw new RucherError(
      'WORKSPACE_NAME_INVALID',
      `Invalid workspace name ${JSON.stringify(name)}: use lowercase letters, digits and dashes`,
    );
  }
}

export function workspaceFilePath(name: string, env?: NodeJS.ProcessEnv): string {
  return join(workspaceDefinition(name, env), WORKSPACE_FILE);
}

export function workspaceExists(name: string, env?: NodeJS.ProcessEnv): boolean {
  return isWorkspaceName(name) && exists(workspaceFilePath(name, env));
}

function parseWorkspaceText(path: string, text: string): WorkspaceFile & OlderKeys {
  try {
    const value = JSON.parse(text) as unknown;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('workspace.json must be an object');
    }
    const file = value as WorkspaceFile & OlderKeys;
    if (file.repos !== undefined && !Array.isArray(file.repos)) {
      throw new Error('repos must be a list');
    }
    for (const repo of file.repos ?? []) {
      if (repo === null || typeof repo !== 'object' || Array.isArray(repo)) {
        throw new Error('repos: each entry needs a path');
      }
      if (typeof repo.path !== 'string') throw new Error('repos: each entry needs a path');
      if (repo.name !== undefined && typeof repo.name !== 'string') {
        throw new Error('repos: name must be a string');
      }
    }
    return file;
  } catch (error) {
    if (error instanceof RucherError) throw error;
    const problem =
      error instanceof SyntaxError
        ? jsonProblem(path, text, error)
        : {
            message: `${path}: ${error instanceof Error ? error.message : String(error)}`,
            line: null,
          };
    throw new RucherError('CONFIG_INVALID', problem.message);
  }
}

interface LoadedWorkspaceFile extends WorkspaceFile {
  liveProblem?: string | undefined;
  held?: boolean | undefined;
  liveText?: string | undefined;
}

function fileKeys(file: LoadedWorkspaceFile): WorkspaceFile & OlderKeys {
  const { liveProblem: _problem, held: _held, liveText: _text, ...rest } = file;
  return rest;
}

function readWorkspaceFile(name: string, env?: NodeJS.ProcessEnv): LoadedWorkspaceFile {
  if (!workspaceExists(name, env)) {
    throw new RucherError(
      'WORKSPACE_NOT_FOUND',
      `No workspace named ${name}: see "rucher ws list"`,
    );
  }
  const path = workspaceFilePath(name, env);
  const text = readFile(path);
  let liveText = text;
  let file: WorkspaceFile & OlderKeys;
  let liveProblem: string | undefined;
  let held = false;
  const kept = env ? lastValidWorkspaceText(env, name) : undefined;
  try {
    file = parseWorkspaceText(path, text);
    const older = 'hosts' in file || 'backends' in file;
    const migrated = older ? migrateWorkspaceFile(file) : file;
    try {
      workspaceConfig({ ...migrated }, path);
      if (older) {
        liveText = serializeWorkspaceFile(migrated);
        writeFile(path, liveText);
        file = migrated;
      } else {
        file = migrated;
      }
    } catch (error) {
      if (!(error instanceof RucherError)) throw error;
      liveProblem = error.message;
      if (kept !== undefined) {
        file = parseWorkspaceText(path, kept);
        held = true;
      } else {
        file = migrated;
      }
    }
  } catch (error) {
    liveProblem = error instanceof Error ? error.message : String(error);
    if (kept === undefined) throw error;
    file = parseWorkspaceText(path, kept);
    held = true;
  }
  // Checked on every load, so a load stopped between the two moves still finishes the notes.
  migrateHarnessNotes(workspaceDefinition(name, env), defaultRunDirectory(name, env));
  if (!('hosts' in file) && !('backends' in file)) return { ...file, liveProblem, held, liveText };
  return { ...migrateWorkspaceFile(file), liveProblem, held, liveText };
}

interface OlderKeys {
  hosts?: Workspace['harnesses'];
  backends?: Workspace['harnesses'];
}

const OLDER_HARNESS_IDS: Readonly<Record<string, string>> = {
  claude: 'claude-code',
  cursor: 'grok-build',
};

/** Rucher 0.5 and older wrote the harness settings under hosts or backends: moved once, then gone. */
export function migrateWorkspaceFile(file: WorkspaceFile & OlderKeys): WorkspaceFile {
  const { hosts, backends, ...rest } = file;
  const older = { ...backends, ...hosts };
  const renamed = Object.fromEntries(
    Object.entries(older).map(([id, value]) => [OLDER_HARNESS_IDS[id] ?? id, value]),
  );
  return { ...rest, harnesses: { ...renamed, ...rest.harnesses } };
}

const OLDER_NOTES = join('backends', 'claude.md');

function migrateHarnessNotes(definition: string, runDirectory: string): void {
  const older = join(definition, OLDER_NOTES);
  const current = join(definition, harnessNotesFile(DEFAULT_HARNESS));
  if (exists(older) && !exists(current)) {
    mkdir(dirname(current), { recursive: true });
    rename(older, current);
  }
  // The run directory's copy is rendered again under its new name.
  for (const folder of [definition, runDirectory]) {
    rm(join(folder, OLDER_NOTES), { force: true });
    const directory = join(folder, dirname(OLDER_NOTES));
    if (exists(directory) && readdir(directory).length === 0) rm(directory, { recursive: true });
  }
}

export function workspaceFileHarnesses(file: WorkspaceFile): Workspace['harnesses'] {
  return file.harnesses ?? {};
}

export function serializeWorkspaceFile(file: WorkspaceFile): string {
  return `${JSON.stringify({ ...fileKeys(file), harnesses: workspaceFileHarnesses(file) }, null, 2)}\n`;
}

function writeWorkspaceFile(name: string, file: WorkspaceFile, env?: NodeJS.ProcessEnv): void {
  const path = workspaceFilePath(name, env);
  writeFile(path, serializeWorkspaceFile(file));
  for (const key of loaded.keys()) if (key.startsWith(`${path}\n`)) loaded.delete(key);
}

// Replaces or adds one top-level value in the text, so that every other byte stays.
function withKey(source: string, key: string, value: unknown): string {
  const indent = /\n([ \t]+)/.exec(source)?.[1] ?? '';
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const written = JSON.stringify(value, null, indent).replaceAll('\n', `${eol}${indent}`);
  let depth = 0;
  let from: number | undefined;
  let to: number | undefined;
  let name: string | undefined;
  let inside = false;
  for (const { 0: token, index } of source.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],:]/g)) {
    if (depth === 1 && inside && (token === ',' || token === '}')) {
      to = index;
      inside = false;
    }
    if (token === '{' || token === '[') depth++;
    else if (token === '}' || token === ']') depth--;
    else if (depth === 1 && token === ':' && name === key) {
      from = index + 1;
      inside = true;
    } else if (depth === 1 && token.startsWith('"')) name = JSON.parse(token) as string;
  }
  if (from !== undefined && to !== undefined) {
    const tail = /\s*$/.exec(source.slice(from, to))![0];
    return `${source.slice(0, from)} ${written}${tail}${source.slice(to)}`;
  }
  const end = source.lastIndexOf('}');
  const body = source.slice(0, end).trimEnd();
  const comma = body.endsWith('{') ? '' : ',';
  const line = indent && eol;
  const added = `${comma}${line}${indent}${JSON.stringify(key)}: ${written}${line}`;
  return `${body}${added}${source.slice(end)}`;
}

function liveWorkspaceProblem(path: string, text: string): string | undefined {
  try {
    const file = parseWorkspaceText(path, text);
    const migrated = 'hosts' in file || 'backends' in file ? migrateWorkspaceFile(file) : file;
    workspaceConfig({ ...migrated }, path);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Writes the `specs` key of a workspace.json alone. */
export function writeWorkspaceSpecs(definition: string, specs: readonly unknown[]): void {
  // A linked file is written where it points to, and stays a link.
  const path = realPath(join(definition, WORKSPACE_FILE));
  const text = readFile(path);
  const problem = liveWorkspaceProblem(path, text);
  if (problem) throw new RucherError('CONFIG_INVALID', problem);
  writeFileAtomic(path, withKey(text, 'specs', specs));
}

// Hooks of every session load workspaces, so a bad config key must not take the workspace down.
function tolerantConfig(
  file: WorkspaceFile,
  origin: string,
): Pick<Workspace, 'config' | 'configProblem'> {
  try {
    return { config: workspaceConfig({ ...file }, origin) };
  } catch (error) {
    if (!(error instanceof RucherError)) throw error;
    return { config: new Map(), configProblem: error.message };
  }
}

const LOADED_SIZE = 64;
const loaded = new Map<string, { stamp: string; workspace: Workspace; text: string }>();

/** Kept until workspace.json changes. */
export function loadWorkspace(name: string, env: NodeJS.ProcessEnv = process.env): Workspace {
  const path = workspaceFilePath(name, env);
  const stat = isWorkspaceName(name) ? statPath(path) : undefined;
  const key = [path, defaultRunDirectory(name, env), env.HOME ?? ''].join('\n');
  const stamp = stat ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : '';
  const cached = loaded.get(key);
  loaded.delete(key);
  if (stat && cached?.stamp === stamp) {
    loaded.set(key, cached);
    return withOwnProfile(cached.workspace, env, cached.text);
  }
  const { workspace, text } = readWorkspace(name, env);
  loaded.set(key, { stamp, workspace, text });
  if (loaded.size > LOADED_SIZE) loaded.delete(loaded.keys().next().value!);
  return withOwnProfile(workspace, env, text);
}

function withOwnProfile(workspace: Workspace, env: NodeJS.ProcessEnv, text: string): Workspace {
  if (workspace.configProblem && !workspace.configHeld) return workspace;
  const profile = profileProblem(env, new Map(), workspace.config, workspace);
  if (!profile) {
    if (!workspace.configProblem) keepValidWorkspace(env, workspace.name, text);
    return workspace;
  }
  const kept = lastValidWorkspaceText(env, workspace.name);
  if (kept !== undefined) {
    try {
      const path = workspaceFilePath(workspace.name, env);
      const file = parseWorkspaceText(path, kept);
      const migrated = 'hosts' in file || 'backends' in file ? migrateWorkspaceFile(file) : file;
      return {
        ...workspace,
        repos: (migrated.repos ?? []).map((repo) => {
          const repoPath = resolve(expandHome(repo.path, env));
          return { path: repoPath, name: repo.name ?? basename(repoPath) };
        }),
        harnesses: workspaceFileHarnesses(migrated),
        specs: migrated.specs,
        config: workspaceConfig({ ...migrated }, path),
        configHeld: true,
        configProblem: profile,
      };
    } catch {
      // The live problem stands when the copy cannot be used.
    }
  }
  return { ...workspace, configProblem: profile };
}

function readWorkspace(
  name: string,
  env: NodeJS.ProcessEnv,
): { workspace: Workspace; text: string } {
  const loaded = readWorkspaceFile(name, env);
  const file = fileKeys(loaded);
  const config = loaded.held
    ? { config: workspaceConfig({ ...file }, workspaceFilePath(name, env)), configHeld: true }
    : tolerantConfig(file, workspaceFilePath(name, env));
  return {
    workspace: {
      name,
      definition: workspaceDefinition(name, env),
      runDirectory: defaultRunDirectory(name, env),
      repos: (file.repos ?? []).map((repo) => {
        const path = resolve(expandHome(repo.path, env));
        return { path, name: repo.name ?? basename(path) };
      }),
      harnesses: workspaceFileHarnesses(file),
      specs: file.specs,
      ...config,
      ...(loaded.liveProblem ? { configProblem: loaded.liveProblem } : {}),
    },
    text: loaded.liveText ?? '',
  };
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
  if (!exists(directory)) return [];
  return readdir(directory)
    .filter((name) => workspaceExists(name, env))
    .sort()
    .map((name) => loadableWorkspace(name, env))
    .filter((workspace): workspace is Workspace => workspace !== undefined);
}

/** The harness ids of workspace.json `harnesses`, Claude Code's when it names none. */
export function workspaceHarnesses(workspace: Workspace): string[] {
  const ids = Object.keys(workspace.harnesses);
  return ids.length ? ids : [DEFAULT_HARNESS];
}

export function workspaceInterfaces(workspace: Workspace): Interface[] {
  return workspaceHarnesses(workspace).flatMap(interfacesOfHarness);
}

function checkedRepo(path: string, env?: NodeJS.ProcessEnv): string {
  const absolute = resolve(expandHome(path, env));
  if (!exists(absolute))
    throw new RucherError('REPO_NOT_FOUND', `Repo path does not exist: ${absolute}`);
  return absolute;
}

// Sessions and repo instructions reference repos by name, so two repos cannot share one.
function requireDistinctNames(workspace: string, repos: readonly WorkspaceRepo[]): void {
  const names = repos.map((repo) => repo.name);
  const shared = names.find((name, index) => names.indexOf(name) !== index);
  if (shared) {
    throw new RucherError(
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
    throw new RucherError('WORKSPACE_EXISTS', `Workspace ${name} already exists`);
  const paths = [...new Set((options.repos ?? []).map((repo) => checkedRepo(repo, env)))];
  const repos = paths.map((path) => ({ path, name: basename(path) }));
  requireDistinctNames(name, repos);
  const definition = workspaceDefinition(name, env);
  const runDirectory = defaultRunDirectory(name, env);
  mkdir(definition, { recursive: true });
  mkdir(runDirectory, { recursive: true });
  writeWorkspaceFile(name, { name, repos, harnesses: {} }, env);
  const instructions = join(definition, AGENTS_FILE);
  if (!exists(instructions)) writeFile(instructions, '');
  return loadWorkspace(name, env);
}

// CLAUDE.md is the legacy name, kept until migrateInstructions renames it.
export function definitionInstructions(workspace: Workspace): string {
  const legacy = exists(join(workspace.definition, INSTRUCTIONS_FILE));
  if (legacy && exists(join(workspace.definition, AGENTS_FILE))) {
    throw new RucherError(
      'WORKSPACE_INSTRUCTIONS_CONFLICT',
      `Workspace ${workspace.name} has both ${AGENTS_FILE} and ${INSTRUCTIONS_FILE} in ${workspace.definition}: remove ${INSTRUCTIONS_FILE}`,
    );
  }
  return legacy ? INSTRUCTIONS_FILE : AGENTS_FILE;
}

export function migrateInstructions(workspace: Workspace): boolean {
  if (definitionInstructions(workspace) !== INSTRUCTIONS_FILE) return false;
  rename(join(workspace.definition, INSTRUCTIONS_FILE), join(workspace.definition, AGENTS_FILE));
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
  if (!exists(directory)) return [];
  const names = new Set(workspace.repos.map((repo) => repo.name));
  return readdirEntries(directory)
    .filter((item) => item.isFile() && item.name.endsWith('.md'))
    .map((item) => {
      const repo = item.name.slice(0, -'.md'.length);
      return { repo, path: join(directory, item.name), orphan: !names.has(repo) };
    })
    .sort((a, b) => a.repo.localeCompare(b.repo));
}

function refuseHeld(workspace: Workspace): void {
  if (workspace.configHeld) {
    throw new RucherError('CONFIG_INVALID', workspace.configProblem ?? 'workspace.json is broken');
  }
}

export function addWorkspaceRepo(name: string, repo: string, env?: NodeJS.ProcessEnv): Workspace {
  const workspace = loadWorkspace(name, env);
  refuseHeld(workspace);
  const file = readWorkspaceFile(name, env);
  if (file.held) {
    throw new RucherError('CONFIG_INVALID', file.liveProblem ?? 'workspace.json is broken');
  }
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
  const workspace = loadWorkspace(name, env);
  refuseHeld(workspace);
  const file = readWorkspaceFile(name, env);
  if (file.held) {
    throw new RucherError('CONFIG_INVALID', file.liveProblem ?? 'workspace.json is broken');
  }
  const path = resolve(expandHome(repo, env));
  const index = workspace.repos.findIndex(
    (existing) => existing.path === path || existing.name === repo,
  );
  if (index === -1) throw new RucherError('REPO_NOT_FOUND', `${repo} is not a repo of ${name}`);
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
  const env = options.env ?? process.env;
  const workspace = loadWorkspace(name, env);
  rm(workspace.definition, { recursive: true, force: true });
  dropWorkspaceOriginals(env, name);
  if (options.purge) rm(workspace.runDirectory, { recursive: true, force: true });
  return workspace;
}
