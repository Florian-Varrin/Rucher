import { RucherError } from '@rucher/protocol';
import { sessionLive } from '../attach.ts';
import { realPathOf } from '../documents.ts';
import type { DatabaseSync } from 'node:sqlite';
import { join, relative } from 'node:path';
import {
  backupFolder,
  defaultRunDirectory,
  exists,
  findGitTrees,
  readFile,
  workspaceDefinition,
  writeFile,
} from '@rucher/system';
import { workspaceOriginalsFolder } from '../definition-files.ts';
import { renderRunDirectory } from '../render.ts';
import {
  renameWorkspaceRows,
  runningWorkspaceSessions,
  workspaceRowCounts,
  type RunningSessionRow,
  type WorkspaceRowCounts,
} from '@rucher/carnet';
import { writeBackup } from './backup.ts';
import { moveWithTrees, treeHolders, type TreeMove } from '../code/git-trees.ts';
import { moveTracked, relocateFailed, UndoList } from './undo.ts';
import {
  isWorkspaceName,
  loadWorkspace,
  serializeWorkspaceFile,
  WORKSPACE_FILE,
  type WorkspaceFile,
  workspaceExists,
  workspaceInterfaces,
} from './workspace.ts';

export interface RenameWorkspaceOptions {
  env?: NodeJS.ProcessEnv | undefined;
  dryRun?: boolean | undefined;
  isAlive: (processId: number) => boolean;
  now?: (() => Date) | undefined;
}

export interface FolderMove {
  what: string;
  from: string;
  to: string;
}

export interface RenamePlan {
  from: string;
  to: string;
  moves: FolderMove[];
  // Git trees inside the run directory, which move with it.
  trees: TreeMove[];
  rows: WorkspaceRowCounts;
  running: RunningSessionRow[];
}

export interface RenameResult extends RenamePlan {
  backup: string;
  paths: number;
  trustMoved: boolean;
  warnings: string[];
}

function requireFree(db: DatabaseSync, name: string, env: NodeJS.ProcessEnv): void {
  const rows = workspaceRowCounts(db, name);
  const taken = [
    workspaceExists(name, env) ? 'a definition' : null,
    exists(workspaceDefinition(name, env)) && !workspaceExists(name, env)
      ? 'a definition folder'
      : null,
    exists(defaultRunDirectory(name, env)) ? 'a run directory' : null,
    exists(workspaceOriginalsFolder(env, 'kinds', name)) ||
    exists(workspaceOriginalsFolder(env, 'presets', name))
      ? 'stored originals'
      : null,
    rows.sessions > 0 ? 'sessions kept after a drop' : null,
  ].filter((reason): reason is string => reason !== null);
  if (taken.length) {
    throw new RucherError(
      'WORKSPACE_EXISTS',
      `Workspace ${name} already has ${taken.join(', ')}: pick another name`,
    );
  }
}

export function planWorkspaceRename(
  db: DatabaseSync,
  from: string,
  to: string,
  options: RenameWorkspaceOptions,
): RenamePlan {
  const env = options.env ?? process.env;
  if (!isWorkspaceName(to)) {
    throw new RucherError(
      'WORKSPACE_NAME_INVALID',
      `Invalid workspace name ${JSON.stringify(to)}: use lowercase letters, digits and dashes`,
    );
  }
  const workspace = loadWorkspace(from, env);
  if (from === to) {
    throw new RucherError('WORKSPACE_EXISTS', `Workspace ${from} already has this name`);
  }
  requireFree(db, to, env);
  const moves: FolderMove[] = [
    { what: 'definition', from: workspace.definition, to: workspaceDefinition(to, env) },
  ];
  const runDirectory = defaultRunDirectory(to, env);
  if (exists(workspace.runDirectory)) {
    moves.push({ what: 'run directory', from: workspace.runDirectory, to: runDirectory });
  }
  for (const family of ['kinds', 'presets'] as const) {
    const fromFolder = workspaceOriginalsFolder(env, family, from);
    if (!exists(fromFolder)) continue;
    moves.push({
      what: `${family} originals`,
      from: fromFolder,
      to: workspaceOriginalsFolder(env, family, to),
    });
  }
  const trees = findGitTrees(workspace.runDirectory).map((tree) => ({
    ...tree,
    to: join(runDirectory, relative(workspace.runDirectory, tree.path)),
    holders: treeHolders(db, tree.path),
  }));
  return {
    from,
    to,
    moves,
    trees,
    rows: workspaceRowCounts(db, from),
    running: runningWorkspaceSessions(db, from).filter((row) => sessionLive(row, options.isAlive)),
  };
}

function rewriteName(definition: string, name: string): void {
  const file = join(definition, WORKSPACE_FILE);
  const content = JSON.parse(readFile(file)) as WorkspaceFile;
  if (!('name' in content)) return;
  writeFile(file, serializeWorkspaceFile({ ...content, name }));
}

// The folders move first and the database last: a failure undoes the moves, the database never changed.
export function renameWorkspace(
  db: DatabaseSync,
  from: string,
  to: string,
  options: RenameWorkspaceOptions,
): RenamePlan | RenameResult {
  const env = options.env ?? process.env;
  const plan = planWorkspaceRename(db, from, to, options);
  if (options.dryRun) return plan;
  if (plan.running.length) {
    throw new RucherError(
      'WORKSPACE_BUSY',
      `${plan.running.length} session${plan.running.length === 1 ? '' : 's'} of ${from} still running: ${plan.running.map((row) => row.name ?? row.id.slice(0, 8)).join(', ')}`,
    );
  }
  const workspace = loadWorkspace(from, env);
  const runDirectories = { from: workspace.runDirectory, to: defaultRunDirectory(to, env) };
  const backup = backupFolder('rename', from, (options.now ?? (() => new Date()))(), env);
  writeBackup(db, backup, plan);
  const harnesses = workspaceInterfaces(workspace);
  const undo = new UndoList();
  let paths = 0;
  const realFrom = realPathOf(runDirectories.from);
  try {
    for (const move of plan.moves) {
      if (move.what === 'run directory') moveWithTrees(undo, move, plan.trees);
      else moveTracked(undo, move);
    }
    rewriteName(workspaceDefinition(to, env), to);
    for (const harness of harnesses) {
      const relocation = harness.relocateProject?.(runDirectories.from, runDirectories.to, env);
      if (!relocation) continue;
      for (const moved of relocation.moves) {
        plan.moves.push({ what: `${harness.displayName} project folder`, ...moved });
      }
      for (const step of relocation.undo) undo.push(step);
    }
    paths = renameWorkspaceRows(db, { from, to }, runDirectories, realFrom).paths;
  } catch (error) {
    relocateFailed(error, undo, backup);
  }
  const warnings: string[] = [];
  let trustMoved = false;
  for (const harness of harnesses) {
    try {
      trustMoved = harness.moveTrust?.(runDirectories.from, runDirectories.to, env) || trustMoved;
    } catch (error) {
      warnings.push(`${harness.displayName} trust entry not moved: ${(error as Error).message}`);
    }
  }
  try {
    renderRunDirectory(loadWorkspace(to, env), { env });
  } catch (error) {
    warnings.push(`run directory not synced: ${(error as Error).message}`);
  }
  return { ...plan, backup, paths, trustMoved, warnings };
}
