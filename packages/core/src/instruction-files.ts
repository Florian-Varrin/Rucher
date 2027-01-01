import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { type MethodResult, RucherError } from '@rucher/protocol';
import {
  exists,
  lstat,
  mkdir,
  plainFileOrAbsent,
  readFile,
  realPath,
  realPathStrict,
  removeFile,
  rename,
  rucherPaths,
  strictlyInside,
  writeFileAtomic,
} from '@rucher/system';
import { globalRuleNames, repoInstructionFile } from './context-files.ts';
import {
  definitionInstructions,
  listWorkspaces,
  loadWorkspace,
  migrateInstructions,
  repoInstructionsPath,
  type Workspace,
} from './workspace/workspace.ts';

type InstructionFile = MethodResult<'instructions.delete'>;
type InstructionsListResult = MethodResult<'instructions.list'>;
type InstructionsSaveResult = MethodResult<'instructions.save'>;
type InstructionsShowResult = MethodResult<'instructions.show'>;

const NEW_RULE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;

function revisionOf(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

function rulesDirectory(env: NodeJS.ProcessEnv): string {
  return join(rucherPaths(env).config, 'rules');
}

function plainName(name: string): boolean {
  return (
    Boolean(name) && !name.includes('/') && !name.includes('\\') && name !== '.' && name !== '..'
  );
}

function ruleName(id: string): string | undefined {
  if (!id.startsWith('rules/')) return undefined;
  const name = id.slice('rules/'.length);
  return plainName(name) && name.endsWith('.md') ? name : undefined;
}

function repoNoteName(id: string): string | undefined {
  if (!id.startsWith('repos/') || !id.endsWith('.md')) return undefined;
  const repo = id.slice('repos/'.length, -'.md'.length);
  return plainName(repo) ? repo : undefined;
}

function ruleFile(env: NodeJS.ProcessEnv, id: string): InstructionFile {
  const path = join(rulesDirectory(env), id.slice('rules/'.length));
  const existsFile = exists(path);
  return {
    id,
    path,
    label: basename(id, '.md'),
    editable: true,
    group: 'Rules for every agent',
    note: existsFile ? 'Listed to every agent' : 'Nothing yet',
    exists: existsFile,
  };
}

function workspaceAgents(workspace: Workspace): InstructionFile {
  const path = join(workspace.definition, definitionInstructions(workspace));
  const existsFile = exists(path);
  return {
    id: 'AGENTS.md',
    path,
    label: 'AGENTS.md',
    editable: true,
    group: 'This workspace',
    note: existsFile ? 'Listed to every agent' : 'Nothing yet',
    exists: existsFile,
  };
}

function repoNote(workspace: Workspace, repo: string): InstructionFile {
  const path = repoInstructionsPath(workspace, repo);
  const existsFile = exists(path);
  return {
    id: `repos/${repo}.md`,
    path,
    label: repo,
    editable: true,
    group: 'Your notes by repo',
    note: existsFile ? 'Listed to every agent' : 'Nothing yet',
    exists: existsFile,
  };
}

function foundRepoFile(workspace: Workspace, repo: string): InstructionFile | undefined {
  const held = workspace.repos.find((item) => item.name === repo);
  if (!held) return undefined;
  const file = repoInstructionFile(held.path);
  if (!file) return undefined;
  return {
    id: `repo:${repo}`,
    path: join(held.path, file),
    label: `${repo} ${file}`,
    editable: false,
    group: 'Found in the repos',
    note: null,
    exists: true,
  };
}

function requireWorkspace(env: NodeJS.ProcessEnv, name: string | undefined): Workspace {
  if (!name) throw new RucherError('NO_WORKSPACE', 'This page needs a workspace');
  return loadWorkspace(name, env);
}

function knownRule(env: NodeJS.ProcessEnv, id: string): boolean {
  const name = ruleName(id);
  if (!name) return false;
  return exists(join(rulesDirectory(env), name)) || NEW_RULE.test(name);
}

function resolveFile(
  env: NodeJS.ProcessEnv,
  workspaceName: string | undefined,
  id: string,
): InstructionFile {
  if (ruleName(id)) {
    if (workspaceName) {
      throw new RucherError('INVALID_INPUT', 'Global rules are edited on the global page');
    }
    if (!knownRule(env, id))
      throw new RucherError('INVALID_INPUT', `Unknown instruction file: ${id}`);
    return ruleFile(env, id);
  }
  const workspace = requireWorkspace(env, workspaceName);
  if (id === 'AGENTS.md') return workspaceAgents(workspace);
  const repo = repoNoteName(id);
  if (repo) {
    if (!workspace.repos.some((item) => item.name === repo)) {
      throw new RucherError('REPO_NOT_FOUND', `No repo named ${repo} in ${workspace.name}`);
    }
    return repoNote(workspace, repo);
  }
  if (id.startsWith('repo:')) {
    const found = foundRepoFile(workspace, id.slice('repo:'.length));
    if (!found) throw new RucherError('INVALID_INPUT', `No instruction file for ${id}`);
    return found;
  }
  throw new RucherError('INVALID_INPUT', `Unknown instruction file: ${id}`);
}

function nearestExisting(path: string): string {
  let current = path;
  for (;;) {
    try {
      lstat(current);
      return current;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const parent = dirname(current);
    if (parent === current) return current;
    current = parent;
  }
}

function realConfig(env: NodeJS.ProcessEnv): { path: string; exists: boolean } {
  const path = rucherPaths(env).config;
  return exists(path)
    ? { path: realPathStrict(path), exists: true }
    : { path: resolve(path), exists: false };
}

function insideRepo(real: string, env: NodeJS.ProcessEnv): boolean {
  return listWorkspaces(env).some((workspace) =>
    workspace.repos.some((repo) => {
      const root = realPath(repo.path);
      return real === root || strictlyInside(real, root);
    }),
  );
}

function underConfig(realParent: string, config: { path: string; exists: boolean }): boolean {
  if (config.exists) return realParent === config.path || strictlyInside(realParent, config.path);
  return realParent === config.path || strictlyInside(config.path, realParent);
}

function refuseWrite(message: string): never {
  throw new RucherError('INVALID_INPUT', message);
}

// A link is refused: save would replace it, and a linked folder would write in its target.
function assertSafePath(env: NodeJS.ProcessEnv, path: string): void {
  if (!plainFileOrAbsent(path)) refuseWrite('Instruction files are not written through a link');
  const existing = nearestExisting(dirname(path));
  let realParent: string;
  try {
    realParent = realPathStrict(existing);
  } catch {
    refuseWrite('Instruction files stay in Rucher folders');
  }
  if (!underConfig(realParent, realConfig(env)) || insideRepo(realParent, env)) {
    refuseWrite('Instruction files stay in Rucher folders');
  }
}

function canWrite(env: NodeJS.ProcessEnv, path: string): boolean {
  try {
    assertSafePath(env, path);
    return true;
  } catch {
    return false;
  }
}

function withWriteFlag(env: NodeJS.ProcessEnv, file: InstructionFile): InstructionFile {
  return file.editable && !canWrite(env, file.path) ? { ...file, editable: false } : file;
}

function readOwned(path: string): string {
  return exists(path) ? readFile(path) : '';
}

export function listInstructionFiles(
  env: NodeJS.ProcessEnv,
  workspaceName?: string,
): InstructionsListResult {
  if (!workspaceName) {
    const names = globalRuleNames(rulesDirectory(env));
    return { files: names.map((name) => withWriteFlag(env, ruleFile(env, `rules/${name}`))) };
  }
  const workspace = loadWorkspace(workspaceName, env);
  return {
    files: [
      withWriteFlag(env, workspaceAgents(workspace)),
      ...workspace.repos.map((repo) => withWriteFlag(env, repoNote(workspace, repo.name))),
      ...workspace.repos.flatMap((repo) => {
        const found = foundRepoFile(workspace, repo.name);
        return found ? [found] : [];
      }),
    ],
  };
}

export function showInstructionFile(
  env: NodeJS.ProcessEnv,
  workspaceName: string | undefined,
  id: string,
): InstructionsShowResult {
  const file = withWriteFlag(env, resolveFile(env, workspaceName, id));
  const text = readOwned(file.path);
  return { ...file, text, revision: revisionOf(text) };
}

export function saveInstructionFile(
  env: NodeJS.ProcessEnv,
  workspaceName: string | undefined,
  id: string,
  text: string,
  revision?: string,
): InstructionsSaveResult {
  const file = resolveFile(env, workspaceName, id);
  if (!file.editable) {
    throw new RucherError('INVALID_INPUT', 'Repo instruction files are listed, never written');
  }
  assertSafePath(env, file.path);
  const current = exists(file.path) ? readFile(file.path) : '';
  if (revision !== undefined && revision !== revisionOf(current)) {
    throw new RucherError('INVALID_INPUT', 'The file changed since it was read');
  }
  let path = file.path;
  if (id === 'AGENTS.md') {
    const workspace = requireWorkspace(env, workspaceName);
    migrateInstructions(workspace);
    path = join(workspace.definition, 'AGENTS.md');
    assertSafePath(env, path);
  }
  mkdir(dirname(path), { recursive: true });
  writeFileAtomic(path, text);
  return { ...resolveFile(env, workspaceName, id), revision: revisionOf(text) };
}

export function renameInstructionFile(
  env: NodeJS.ProcessEnv,
  workspaceName: string | undefined,
  id: string,
  to: string,
): InstructionsSaveResult {
  const toName = ruleName(to);
  if (workspaceName || !ruleName(id) || !toName || !NEW_RULE.test(toName)) {
    throw new RucherError('INVALID_INPUT', 'Only a global rule can be renamed');
  }
  if (!knownRule(env, id)) throw new RucherError('INVALID_INPUT', `No instruction file: ${id}`);
  const from = ruleFile(env, id);
  if (!from.exists) throw new RucherError('INVALID_INPUT', `No instruction file: ${id}`);
  const target = ruleFile(env, to);
  if (target.exists) throw new RucherError('INVALID_INPUT', `${to} already exists`);
  assertSafePath(env, from.path);
  assertSafePath(env, target.path);
  mkdir(rulesDirectory(env), { recursive: true });
  rename(from.path, target.path);
  const text = readFile(target.path);
  return { ...ruleFile(env, to), revision: revisionOf(text) };
}

export function deleteInstructionFile(
  env: NodeJS.ProcessEnv,
  workspaceName: string | undefined,
  id: string,
): InstructionFile {
  if (workspaceName || !ruleName(id) || !knownRule(env, id)) {
    throw new RucherError('INVALID_INPUT', 'Only a global rule can be deleted');
  }
  const file = ruleFile(env, id);
  if (file.exists) {
    assertSafePath(env, file.path);
    removeFile(file.path);
  }
  return ruleFile(env, id);
}
