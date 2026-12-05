import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { basename, dirname, join, relative } from 'node:path';
import { isLeaf } from '../config/schema.ts';
import { CarnetError } from '../errors.ts';
import { hostById } from '../hosts/host.ts';
import { renderRunDirectory } from '../render.ts';
import { GENERATED_MARKER, mergeSettings } from '../run-directory-files.ts';
import {
  mergeWorkspaceRows,
  realPathOf,
  nextNoteNumber,
  runningWorkspaceSessions,
  workspaceRowCounts,
  type RunningSessionRow,
  type WorkspaceRowCounts,
} from '../workspace-rows.ts';
import { backupFolder, writeBackup } from './backup.ts';
import { findGitTrees, moveWithTrees, treeHolders, type TreeMove } from './git-trees.ts';
import { moveTracked, relocateFailed, UndoList } from './undo.ts';
import {
  AGENTS_FILE,
  definitionInstructions,
  loadWorkspace,
  migrateInstructions,
  repoInstructionFiles,
  repoInstructionsPath,
  type Workspace,
  WORKSPACE_FILE,
  type WorkspaceFile,
  workspaceFileHosts,
  workspaceHosts,
  serializeWorkspaceFile,
} from './workspace.ts';

export interface MergeWorkspacesOptions {
  env?: NodeJS.ProcessEnv | undefined;
  isAlive: (processId: number) => boolean;
  now?: (() => Date) | undefined;
}

export interface FileMove {
  from: string;
  to: string;
}

export interface MergePlan {
  from: string;
  into: string;
  rows: WorkspaceRowCounts;
  // from's notes are shifted to start at firstNumber in into, keeping their order.
  firstNumber: number;
  lastNumber: number;
  running: RunningSessionRow[];
  reposAdded: string[];
  reposRenamed: [string, string][];
  settingsConflicts: string[];
  reports: FileMove[];
  sandboxes: FileMove[];
  trees: TreeMove[];
  files: FileMove[];
  // from's instruction file, appended to into's AGENTS.md.
  instructions: string;
  repoInstructions: FileMove[];
}

export interface MergeResult extends MergePlan {
  backup: string;
  projectMoves: number;
  trustDropped: boolean;
  instructionsPath: string;
  warnings: string[];
}

const BACKENDS_NOTES = join('backends', 'claude.md');
const REPORT_FAMILY = /(\.plan\.md|\.research\.md|\.md)$/;

function readFile(workspace: Workspace): WorkspaceFile {
  return JSON.parse(
    readFileSync(join(workspace.definition, WORKSPACE_FILE), 'utf8'),
  ) as WorkspaceFile;
}

function entries(folder: string): string[] {
  return existsSync(folder) ? readdirSync(folder).sort() : [];
}

function busy(db: DatabaseSync, names: string[], isAlive: MergeWorkspacesOptions['isAlive']) {
  return names.flatMap((name) =>
    runningWorkspaceSessions(db, name).filter((row) => isAlive(row.hostPid)),
  );
}

function sessionNameConflicts(db: DatabaseSync, from: string, into: string): string[] {
  return (
    db
      .prepare(
        `SELECT name FROM sessions WHERE workspace = ? AND name IS NOT NULL
         AND name IN (SELECT name FROM sessions WHERE workspace = ? AND name IS NOT NULL)
         ORDER BY name`,
      )
      .all(from, into) as { name: string }[]
  ).map((row) => row.name);
}

function repoPlan(from: Workspace, into: Workspace) {
  const added: string[] = [];
  const renamed: [string, string][] = [];
  for (const repo of from.repos) {
    const samePath = into.repos.find((existing) => existing.path === repo.path);
    if (samePath) {
      if (samePath.name !== repo.name) renamed.push([repo.name, samePath.name]);
      continue;
    }
    if (into.repos.some((existing) => existing.name === repo.name)) {
      throw new CarnetError(
        'REPO_NAME_TAKEN',
        `${into.name} already has a repo named ${repo.name} at another path than ${repo.path}: rename one of them first`,
      );
    }
    added.push(repo.path);
  }
  return { added, renamed };
}

function conflicts(base: unknown, extra: unknown, path: string[] = []): string[] {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  if (isObject(base) && isObject(extra)) {
    return Object.keys(extra).flatMap((key) =>
      key in base ? conflicts(base[key], extra[key], [...path, key]) : [],
    );
  }
  if (Array.isArray(base) && Array.isArray(extra)) return [];
  return JSON.stringify(base) === JSON.stringify(extra) ? [] : [path.join('.')];
}

// An older backends key compares and merges as hosts.
function settingsOf(file: WorkspaceFile): Record<string, unknown> {
  const { name: _name, repos: _repos, backends: _backends, ...rest } = file;
  const hosts = workspaceFileHosts(file);
  return Object.keys(hosts).length ? { ...rest, hosts } : rest;
}

// A report and the plan or research it kept travel together, so keptReportPath still finds them.
function reportMoves(from: Workspace, into: Workspace): FileMove[] {
  const source = join(from.runDirectory, 'reports');
  const target = join(into.runDirectory, 'reports');
  const families = new Map<string, string[]>();
  for (const file of entries(source)) {
    const family = file.replace(REPORT_FAMILY, '');
    families.set(family, [...(families.get(family) ?? []), file]);
  }
  return [...families].flatMap(([family, files]) => {
    const taken = files.some((file) => existsSync(join(target, file)));
    return files.map((file) => ({
      from: join(source, file),
      to: join(target, taken ? `${from.name}-${family}${file.slice(family.length)}` : file),
    }));
  });
}

function sandboxMoves(from: Workspace, into: Workspace): FileMove[] {
  const source = join(from.runDirectory, 'sandboxes');
  const target = join(into.runDirectory, 'sandboxes');
  return entries(source).map((name) => ({
    from: join(source, name),
    to: join(target, existsSync(join(target, name)) ? `${from.name}-${name}` : name),
  }));
}

function generated(path: string): boolean {
  if (!lstatSync(path).isFile()) return false;
  return readFileSync(path, 'utf8').includes(GENERATED_MARKER);
}

const OWN_FOLDERS = ['reports', 'sandboxes'];

// A git tree keeps its place (where worktrees are looked for), with the from- prefix if taken.
function treeMoves(db: DatabaseSync, from: Workspace, into: Workspace): TreeMove[] {
  return findGitTrees(from.runDirectory, OWN_FOLDERS).map((tree) => {
    const rest = relative(from.runDirectory, tree.path);
    const target = join(into.runDirectory, rest);
    return {
      ...tree,
      to: existsSync(target) ? join(dirname(target), `${from.name}-${basename(target)}`) : target,
      holders: treeHolders(db, tree.path),
    };
  });
}

// Hand-written files of the run directory; the generated ones are rendered again for into.
function fileMoves(from: Workspace, into: Workspace, trees: readonly TreeMove[]): FileMove[] {
  const moves: FileMove[] = [];
  const treePaths = new Set(trees.map((tree) => tree.path));
  const visit = (folder: string) => {
    for (const name of entries(folder)) {
      const path = join(folder, name);
      const rest = relative(from.runDirectory, path);
      if (OWN_FOLDERS.includes(rest) || treePaths.has(path)) continue;
      if (lstatSync(path).isDirectory()) {
        visit(path);
        continue;
      }
      if (generated(path)) continue;
      const target = join(into.runDirectory, rest);
      moves.push({
        from: path,
        to: existsSync(target) ? join(into.runDirectory, `merged-${from.name}`, rest) : target,
      });
    }
  };
  visit(from.runDirectory);
  return moves;
}

export function planWorkspaceMerge(
  db: DatabaseSync,
  fromName: string,
  intoName: string,
  options: MergeWorkspacesOptions,
): MergePlan {
  const env = options.env ?? process.env;
  if (fromName === intoName) {
    throw new CarnetError('WORKSPACE_EXISTS', 'Cannot merge a workspace into itself');
  }
  const from = loadWorkspace(fromName, env);
  const into = loadWorkspace(intoName, env);
  const names = sessionNameConflicts(db, fromName, intoName);
  if (names.length) {
    throw new CarnetError(
      'SESSION_NAME_TAKEN',
      `${intoName} already has sessions named ${names.join(', ')}: rename them in ${fromName} first (rucher sessions rename <name> <new> --ws ${fromName})`,
    );
  }
  const repos = repoPlan(from, into);
  const instructions = definitionInstructions(from);
  definitionInstructions(into);
  const rows = workspaceRowCounts(db, fromName);
  const firstNumber = nextNoteNumber(db, intoName);
  const trees = treeMoves(db, from, into);
  const top = db
    .prepare('SELECT COALESCE(MAX(number), 0) AS top FROM notes WHERE workspace = ?')
    .get(fromName) as { top: number };
  return {
    from: fromName,
    into: intoName,
    rows,
    firstNumber,
    lastNumber: firstNumber - 1 + Number(top.top),
    running: busy(db, [fromName, intoName], options.isAlive),
    reposAdded: repos.added,
    reposRenamed: repos.renamed,
    settingsConflicts: conflicts(settingsOf(readFile(into)), settingsOf(readFile(from))),
    reports: reportMoves(from, into),
    sandboxes: sandboxMoves(from, into),
    trees,
    files: fileMoves(from, into, trees),
    instructions,
    repoInstructions: repoInstructionMoves(from, into, repos.renamed),
  };
}

// A repo both workspaces hold under different names takes into's name, like in the notes.
function repoInstructionMoves(
  from: Workspace,
  into: Workspace,
  renamed: readonly [string, string][],
): FileMove[] {
  const names = new Map(renamed);
  return repoInstructionFiles(from).map((file) => ({
    from: file.path,
    to: repoInstructionsPath(into, names.get(file.repo) ?? file.repo),
  }));
}

function appendUnder(target: string, source: string, heading: string): void {
  if (!existsSync(source)) return;
  const added = readFileSync(source, 'utf8').trim();
  if (!added) return;
  mkdirSync(dirname(target), { recursive: true });
  const current = existsSync(target) ? readFileSync(target, 'utf8').trimEnd() : '';
  writeFileSync(target, `${current ? `${current}\n\n` : ''}${heading}\n\n${added}\n`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Flatten lets run.kinds win over run.<kind>. Both files are written as kinds first, so the
// destination leaf is the only one merge can keep.
function normalizeRun(settings: Record<string, unknown>): Record<string, unknown> {
  const run = settings.run;
  if (!isRecord(run)) return settings;
  const { default: fallback, kinds, ...shorthand } = run;
  const named = isRecord(kinds) ? kinds : {};
  const mergedKinds = { ...shorthand, ...named };
  const next: Record<string, unknown> = {};
  if (fallback !== undefined) next.default = fallback;
  if (Object.keys(mergedKinds).length > 0) next.kinds = mergedKinds;
  return { ...settings, run: next };
}

function writeDefinition(from: Workspace, into: Workspace, plan: MergePlan): void {
  const fromFile = readFile(from);
  const intoFile = readFile(into);
  const merged: WorkspaceFile = {
    ...mergeSettings(
      normalizeRun(settingsOf(fromFile)),
      normalizeRun(settingsOf(intoFile)),
      isLeaf,
    ),
    name: into.name,
    repos: [
      ...(intoFile.repos ?? []),
      // loadWorkspace resolves the repos in file order.
      ...(fromFile.repos ?? []).filter((_, index) =>
        plan.reposAdded.includes(from.repos[index]?.path ?? ''),
      ),
    ],
  };
  writeFileSync(join(into.definition, WORKSPACE_FILE), serializeWorkspaceFile(merged));
  const heading = `## Ex-workspace ${from.name}`;
  migrateInstructions(into);
  appendUnder(
    join(into.definition, AGENTS_FILE),
    join(from.definition, plan.instructions),
    heading,
  );
  for (const move of plan.repoInstructions) appendUnder(move.to, move.from, heading);
  appendUnder(
    join(into.definition, BACKENDS_NOTES),
    join(from.definition, BACKENDS_NOTES),
    heading,
  );
}

function moveAway(from: string, to: string): void {
  if (!existsSync(from)) return;
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    cpSync(from, to, { recursive: true });
    rmSync(from, { recursive: true, force: true });
  }
}

// Files move first and the database last: a failure undoes the moves, the database never changed.
// The definition is rewritten only after the commit, from the plan the human saw.
export function mergeWorkspaces(
  db: DatabaseSync,
  fromName: string,
  intoName: string,
  options: MergeWorkspacesOptions,
): MergeResult {
  const env = options.env ?? process.env;
  const plan = planWorkspaceMerge(db, fromName, intoName, options);
  if (plan.running.length) {
    throw new CarnetError(
      'WORKSPACE_BUSY',
      `${plan.running.length} session${plan.running.length === 1 ? '' : 's'} still running in ${fromName} or ${intoName}: ${plan.running.map((row) => row.name ?? row.id.slice(0, 8)).join(', ')}`,
    );
  }
  const from = loadWorkspace(fromName, env);
  const into = loadWorkspace(intoName, env);
  const backup = backupFolder('merge', fromName, (options.now ?? (() => new Date()))(), env);
  writeBackup(db, backup, plan);
  const hosts = workspaceHosts(from).map((id) => hostById(id));
  const undo = new UndoList();
  let projectMoves = 0;
  const realFrom = realPathOf(from.runDirectory);
  try {
    for (const host of hosts) {
      const relocation = host.relocateProject?.(from.runDirectory, into.runDirectory, env, 'merge');
      if (!relocation) continue;
      projectMoves += relocation.moves.length;
      for (const step of relocation.undo) undo.push(step);
    }
    for (const tree of plan.trees) {
      mkdirSync(dirname(tree.to), { recursive: true });
      moveWithTrees(undo, { from: tree.path, to: tree.to }, [tree]);
    }
    for (const move of [...plan.reports, ...plan.sandboxes, ...plan.files]) {
      mkdirSync(dirname(move.to), { recursive: true });
      moveTracked(undo, move);
    }
    const renamed = new Map(
      [
        ...plan.reports,
        ...plan.sandboxes,
        ...plan.trees.map((tree) => ({ ...tree, from: tree.path })),
      ]
        .filter(
          (move) => move.to !== join(into.runDirectory, relative(from.runDirectory, move.from)),
        )
        .map((move) => [move.from, move.to]),
    );
    mergeWorkspaceRows(db, {
      names: { from: fromName, into: intoName },
      runDirectories: { from: from.runDirectory, into: into.runDirectory },
      paths: renamed,
      repos: new Map(plan.reposRenamed),
      realFrom,
    });
  } catch (error) {
    relocateFailed(error, undo, backup);
  }
  const warnings: string[] = [];
  const attempt = (what: string, run: () => void) => {
    try {
      run();
    } catch (error) {
      warnings.push(`${what}: ${(error as Error).message}`);
    }
  };
  attempt('definition not merged', () => writeDefinition(from, into, plan));
  attempt('definition of the merged workspace not moved to the backup', () => {
    moveAway(from.definition, join(backup, 'definition'));
    moveAway(from.runDirectory, join(backup, 'run-directory'));
  });
  let trustDropped = false;
  for (const host of hosts) {
    attempt(`${host.displayName} trust entry not dropped`, () => {
      trustDropped = host.moveTrust?.(from.runDirectory, null, env) || trustDropped;
    });
  }
  attempt('run directory not synced', () => {
    renderRunDirectory(loadWorkspace(intoName, env), { env });
  });
  return {
    ...plan,
    backup,
    projectMoves,
    trustDropped,
    instructionsPath: join(into.definition, AGENTS_FILE),
    warnings,
  };
}
