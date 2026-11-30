import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { CarnetError } from '../errors.ts';
import { hostById } from '../hosts/host.ts';
import { defaultRunDirectory, workspaceDefinition } from '../paths.ts';
import { renderRunDirectory } from '../render.ts';
import {
  renameWorkspaceRows,
  runningWorkspaceSessions,
  workspaceRowCounts,
  type RunningSessionRow,
  type WorkspaceRowCounts,
} from '../workspace-rows.ts';
import { backupFolder, writeBackup } from './backup.ts';
import { shellQuote, UndoList } from './undo.ts';
import {
  isWorkspaceName,
  loadWorkspace,
  WORKSPACE_FILE,
  workspaceExists,
  workspaceHosts,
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
    existsSync(workspaceDefinition(name, env)) && !workspaceExists(name, env)
      ? 'a definition folder'
      : null,
    existsSync(defaultRunDirectory(name, env)) ? 'a run directory' : null,
    rows.sessions + rows.notes + rows.activeDays > 0 ? 'sessions or notes kept after a drop' : null,
  ].filter((reason): reason is string => reason !== null);
  if (taken.length) {
    throw new CarnetError(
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
    throw new CarnetError(
      'WORKSPACE_NAME_INVALID',
      `Invalid workspace name ${JSON.stringify(to)}: use lowercase letters, digits and dashes`,
    );
  }
  const workspace = loadWorkspace(from, env);
  if (from === to) {
    throw new CarnetError('WORKSPACE_EXISTS', `Workspace ${from} already has this name`);
  }
  requireFree(db, to, env);
  const moves: FolderMove[] = [
    { what: 'definition', from: workspace.definition, to: workspaceDefinition(to, env) },
  ];
  const runDirectory = defaultRunDirectory(to, env);
  if (existsSync(workspace.runDirectory)) {
    moves.push({ what: 'run directory', from: workspace.runDirectory, to: runDirectory });
  }
  return {
    from,
    to,
    moves,
    rows: workspaceRowCounts(db, from),
    running: runningWorkspaceSessions(db, from).filter((row) => options.isAlive(row.hostPid)),
  };
}

function rewriteName(definition: string, name: string): void {
  const file = join(definition, WORKSPACE_FILE);
  const content = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  if (!('name' in content)) return;
  writeFileSync(file, `${JSON.stringify({ ...content, name }, null, 2)}\n`);
}

function moveFolder(undo: UndoList, move: FolderMove): void {
  renameSync(move.from, move.to);
  undo.push({
    command: `mv ${shellQuote(move.to)} ${shellQuote(move.from)}`,
    run: () => renameSync(move.to, move.from),
  });
}

function failed(error: unknown, undo: UndoList, backup: string): never {
  const outcome = undo.undo();
  const cause = error instanceof Error ? error.message : String(error);
  if (outcome.left.length === 0) {
    if (error instanceof CarnetError) throw error;
    throw new CarnetError('WORKSPACE_RELOCATE_FAILED', `${cause}; nothing was changed`);
  }
  throw new CarnetError(
    'WORKSPACE_RELOCATE_FAILED',
    `${cause}; undo stopped, run by hand:\n${outcome.left.join('\n')}\nDatabase backup: ${join(backup, 'carnet.db')}`,
  );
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
    throw new CarnetError(
      'WORKSPACE_BUSY',
      `${plan.running.length} session${plan.running.length === 1 ? '' : 's'} of ${from} still running: ${plan.running.map((row) => row.name ?? row.id.slice(0, 8)).join(', ')}`,
    );
  }
  const workspace = loadWorkspace(from, env);
  const runDirectories = { from: workspace.runDirectory, to: defaultRunDirectory(to, env) };
  const backup = backupFolder('rename', from, (options.now ?? (() => new Date()))(), env);
  writeBackup(db, backup, plan);
  const hosts = workspaceHosts(workspace).map((id) => hostById(id));
  const undo = new UndoList();
  let paths = 0;
  try {
    for (const move of plan.moves) moveFolder(undo, move);
    rewriteName(workspaceDefinition(to, env), to);
    for (const host of hosts) {
      const moved = host.relocateProject?.(runDirectories.from, runDirectories.to, env);
      if (!moved) continue;
      plan.moves.push({ what: `${host.displayName} project folder`, ...moved });
      undo.push({
        command: `mv ${shellQuote(moved.to)} ${shellQuote(moved.from)}`,
        run: () => renameSync(moved.to, moved.from),
      });
    }
    paths = renameWorkspaceRows(db, { from, to }, runDirectories).paths;
  } catch (error) {
    failed(error, undo, backup);
  }
  const warnings: string[] = [];
  let trustMoved = false;
  for (const host of hosts) {
    try {
      trustMoved = host.moveTrust?.(runDirectories.from, runDirectories.to, env) || trustMoved;
    } catch (error) {
      warnings.push(`${host.displayName} trust entry not moved: ${(error as Error).message}`);
    }
  }
  try {
    renderRunDirectory(loadWorkspace(to, env), { env });
  } catch (error) {
    warnings.push(`run directory not synced: ${(error as Error).message}`);
  }
  return { ...plan, backup, paths, trustMoved, warnings };
}
