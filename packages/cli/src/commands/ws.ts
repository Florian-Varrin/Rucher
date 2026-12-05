import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import {
  addWorkspaceRepo,
  archiveWorkspaceSessions,
  CLAUDE_BACKEND_NOTES,
  CLAUDE_NATIVE_FILES,
  CarnetError,
  createWorkspace,
  definitionInstructions,
  deleteWorkspaceNotes,
  dropWorkspace,
  listWorkspaces,
  loadWorkspace,
  migrateInstructions,
  openWorkspaceCarnet,
  repoInstructionFiles,
  repoInstructionsPath,
  removeWorkspaceRepo,
  type MergePlan,
  mergeWorkspaces,
  planWorkspaceMerge,
  type RenamePlan,
  type RenameResult,
  renameWorkspace,
  renderRunDirectory,
  type Session,
  type TreeMove,
  serializeWorkspaceFile,
  type Workspace,
  WORKSPACE_FILE,
  type WorkspaceFile,
  workspaceContext,
  workspaceSessionCounts,
} from '@rucher/carnet';
import { paint } from '../color.ts';
import type { Io } from '../io.ts';
import { CliError } from '../session.ts';
import { currentWorkspace } from '../workspace-option.ts';
import { processIsAlive } from './sessions.ts';

export interface WorkspaceOptions {
  workspace?: string | undefined;
}

function carnetErrors(io: Io, run: () => number): number {
  try {
    return run();
  } catch (error) {
    if (error instanceof CarnetError) {
      io.stderr(`error: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

function rendered(workspace: Workspace, io: Io): string[] {
  const result = renderRunDirectory(workspace, { env: io.env });
  return [
    ...result.notices,
    ...result.written.map((path) => `written ${path}`),
    ...result.removed.map((path) => `removed ${path}`),
  ];
}

function withChanges(line: string, changes: string[]): string {
  return `${line}${changes.length ? ` (${changes.join(', ')})` : ''}\n`;
}

const LOADING_LABELS = { native: 'loaded by Claude Code', listed: 'imported', skipped: 'skipped' };

function instructionLines(workspace: Workspace, colors: ReturnType<typeof paint>): string[] {
  const context = workspaceContext(workspace, {
    nativeFiles: CLAUDE_NATIVE_FILES,
    workspaceText: false,
  });
  const dim = (text: string) => colors.dim(text);
  const file = definitionInstructions(workspace);
  const lines = [
    `  workspace: ${existsSync(join(workspace.definition, file)) ? file : dim('none')}`,
  ];
  if (existsSync(join(workspace.definition, CLAUDE_BACKEND_NOTES))) {
    lines.push(`  Claude Code only: ${CLAUDE_BACKEND_NOTES}`);
  }
  for (const repo of context.repos) {
    const own = repo.own.map((file) => `${file.file} ${dim(`(${LOADING_LABELS[file.loading]})`)}`);
    lines.push(
      `  ${repo.name}: yours ${repo.personal?.file ?? dim('none')}, the repo's ${own.length ? own.join(', ') : dim('none')}`,
    );
  }
  for (const orphan of repoInstructionFiles(workspace).filter((file) => file.orphan)) {
    lines.push(`  ${orphan.repo}: ${join('repos', `${orphan.repo}.md`)} ${dim('(no such repo)')}`);
  }
  return lines;
}

export function workspaceShow(io: Io, options: WorkspaceOptions = {}): number {
  return carnetErrors(io, () => {
    const colors = paint(io);
    const workspace = currentWorkspace(io, options.workspace);
    const repos = workspace.repos.length
      ? workspace.repos.map((repo) => `  ${repo.name}  ${colors.dim(repo.path)}`).join('\n')
      : `  ${colors.dim('none')}`;
    io.stdout(
      `${colors.bold(workspace.name)}\ndefinition: ${workspace.definition}\nrun directory: ${workspace.runDirectory}\nrepos:\n${repos}\ninstructions:\n${instructionLines(workspace, colors).join('\n')}\n`,
    );
    return 0;
  });
}

export function workspaceAdd(repo: string, io: Io, options: WorkspaceOptions = {}): number {
  return carnetErrors(io, () => {
    const found = currentWorkspace(io, options.workspace);
    const path = resolve(io.cwd, repo);
    const workspace = addWorkspaceRepo(found.name, path, io.env);
    io.stdout(withChanges(`added ${basename(path)} to ${workspace.name}`, rendered(workspace, io)));
    return 0;
  });
}

export function workspaceRemove(repo: string, io: Io, options: WorkspaceOptions = {}): number {
  return carnetErrors(io, () => {
    const found = currentWorkspace(io, options.workspace);
    const workspace = removeWorkspaceRepo(found.name, resolve(io.cwd, repo), io.env);
    io.stdout(
      withChanges(`removed ${basename(repo)} from ${workspace.name}`, rendered(workspace, io)),
    );
    return 0;
  });
}

export function workspaceSync(io: Io, options: WorkspaceOptions = {}): number {
  return carnetErrors(io, () => {
    const workspace = currentWorkspace(io, options.workspace);
    const changes = rendered(workspace, io);
    io.stdout(
      changes.length
        ? `${[`synced ${workspace.name}`, ...changes.map((change) => `  ${change}`)].join('\n')}\n`
        : `${workspace.name} already in sync\n`,
    );
    return 0;
  });
}

export interface WorkspacePathOptions extends WorkspaceOptions {
  definition?: boolean | undefined;
}

export function workspacePath(io: Io, options: WorkspacePathOptions = {}): number {
  return carnetErrors(io, () => {
    const workspace = currentWorkspace(io, options.workspace);
    io.stdout(`${options.definition ? workspace.definition : workspace.runDirectory}\n`);
    return 0;
  });
}

export interface WorkspaceEditOptions extends WorkspaceOptions {
  json?: boolean | undefined;
  // A repo name: its personal instructions, repos/<name>.md.
  repo?: string | undefined;
  openEditor?: ((file: string) => number) | undefined;
  confirm?: ((question: string) => Promise<boolean>) | undefined;
}

export function editorCommand(env: NodeJS.ProcessEnv): string {
  return env.VISUAL || env.EDITOR || 'vi';
}

function openEditorFor(io: Io): (file: string) => number {
  return (file) => {
    const result = spawnSync(`${editorCommand(io.env)} "$RUCHER_EDIT_FILE"`, {
      shell: true,
      stdio: 'inherit',
      env: { ...io.env, RUCHER_EDIT_FILE: file },
    });
    return result.status ?? 1;
  };
}

function invalidWorkspaceFile(name: string, io: Io): string | null {
  try {
    loadWorkspace(name, io.env);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function editedFile(workspace: Workspace, options: WorkspaceEditOptions, io: Io): string {
  if (options.json) return join(workspace.definition, WORKSPACE_FILE);
  if (options.repo !== undefined) {
    if (!workspace.repos.some((repo) => repo.name === options.repo)) {
      throw new CarnetError(
        'REPO_NOT_FOUND',
        `${options.repo} is not a repo of ${workspace.name}: see "rucher ws show --ws ${workspace.name}"`,
      );
    }
    const file = repoInstructionsPath(workspace, options.repo);
    mkdirSync(dirname(file), { recursive: true });
    if (!existsSync(file)) writeFileSync(file, '');
    return file;
  }
  if (migrateInstructions(workspace)) {
    io.stderr(`renamed CLAUDE.md to AGENTS.md in the definition of ${workspace.name}\n`);
  }
  return join(workspace.definition, definitionInstructions(workspace));
}

export async function workspaceEdit(io: Io, options: WorkspaceEditOptions = {}): Promise<number> {
  let workspace: Workspace;
  let file: string;
  try {
    workspace = currentWorkspace(io, options.workspace);
    file = editedFile(workspace, options, io);
  } catch (error) {
    if (error instanceof CarnetError) {
      io.stderr(`error: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
  const original = readFileSync(file, 'utf8');
  const openEditor = options.openEditor ?? openEditorFor(io);
  for (;;) {
    if (openEditor(file) !== 0) {
      io.stderr(`error: ${editorCommand(io.env)} exited with an error, nothing synced\n`);
      return 1;
    }
    const problem = options.json ? invalidWorkspaceFile(workspace.name, io) : null;
    if (!problem) break;
    io.stderr(`error: ${WORKSPACE_FILE} is invalid: ${problem}\n`);
    if (!options.confirm || !(await options.confirm('Edit it again? [Y/n] '))) {
      writeFileSync(file, original);
      io.stderr(`restored the previous ${WORKSPACE_FILE}\n`);
      return 1;
    }
  }
  if (options.json) moveBackendsKey(file);
  return workspaceSync(io, { workspace: workspace.name });
}

function moveBackendsKey(file: string): void {
  const content = JSON.parse(readFileSync(file, 'utf8')) as WorkspaceFile;
  if ('backends' in content) writeFileSync(file, serializeWorkspaceFile(content));
}

type IsAlive = (processId: number) => boolean;

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export function workspaceList(io: Io): number {
  const colors = paint(io);
  const workspaces = listWorkspaces(io.env);
  if (workspaces.length === 0) {
    io.stdout(`${colors.dim('no workspace yet, create one with `rucher ws create <name>`')}\n`);
    return 0;
  }
  const carnet = openWorkspaceCarnet(null, { env: io.env });
  const sessions = workspaceSessionCounts(carnet.db);
  carnet.close();
  const width = Math.max(...workspaces.map((workspace) => workspace.name.length));
  const lines = workspaces.map(
    (workspace) =>
      `${colors.bold(workspace.name.padEnd(width))}  ${plural(workspace.repos.length, 'repo')}  ${plural(sessions.get(workspace.name) ?? 0, 'session')}  ${colors.dim(workspace.runDirectory)}`,
  );
  io.stdout(`${lines.join('\n')}\n`);
  return 0;
}

export interface WorkspaceCreateOptions {
  repos?: string[] | undefined;
}

export function workspaceCreate(
  name: string,
  io: Io,
  options: WorkspaceCreateOptions = {},
): number {
  const colors = paint(io);
  const workspace = createWorkspace(name, {
    repos: options.repos?.map((repo) => resolve(io.cwd, repo)),
    env: io.env,
  });
  const result = renderRunDirectory(workspace, { env: io.env });
  const lines = [
    `${colors.bold(workspace.name)} created`,
    `  definition: ${workspace.definition}`,
    `  run directory: ${workspace.runDirectory}`,
    `  repos: ${workspace.repos.length ? workspace.repos.map((repo) => repo.path).join(', ') : 'none yet, add them with `rucher ws add <path> --ws ' + workspace.name + '`'}`,
    ...result.written.map((path) => `  written ${path}`),
    '',
    'Accept the Claude Code trust prompt in its first session: until then the run directory settings are ignored, and rucher passes the repos with --add-dir.',
    `Next: \`rucher ws edit --ws ${workspace.name}\` for its instructions, then \`rucher new <session> --ws ${workspace.name}\`.`,
  ];
  io.stdout(`${lines.join('\n')}\n`);
  return 0;
}

function liveSessions(carnet: ReturnType<typeof openWorkspaceCarnet>, isAlive: IsAlive): Session[] {
  return carnet.sessions
    .list({ includeTemp: true })
    .filter(
      (session) =>
        session.status === 'running' && session.hostPid !== null && isAlive(session.hostPid),
    );
}

function refuseLive(
  carnet: ReturnType<typeof openWorkspaceCarnet>,
  action: string,
  isAlive: IsAlive,
) {
  const live = liveSessions(carnet, isAlive);
  if (live.length) {
    throw new CliError(
      `${plural(live.length, 'session')} of ${carnet.workspace?.name} still running: ${live.map((session) => session.name ?? session.id.slice(0, 8)).join(', ')}`,
      `end them before you ${action} the workspace`,
    );
  }
}

export interface WorkspaceDropOptions {
  isAlive?: IsAlive | undefined;
  purge?: boolean | undefined;
  now?: (() => Date) | undefined;
}

export function workspaceDrop(name: string, io: Io, options: WorkspaceDropOptions = {}): number {
  const carnet = openWorkspaceCarnet(loadWorkspace(name, io.env), { env: io.env });
  try {
    refuseLive(carnet, 'drop', options.isAlive ?? processIsAlive);
    const at = (options.now ?? (() => new Date()))().toISOString();
    const archived = archiveWorkspaceSessions(carnet.db, name, at);
    carnet.releaseClosedSandboxes();
    const deletedNotes = options.purge ? deleteWorkspaceNotes(carnet.db, name) : 0;
    const workspace = dropWorkspace(name, { purge: options.purge, env: io.env });
    const lines = [
      `dropped ${name}: definition ${workspace.definition} removed`,
      `  sessions archived: ${archived}`,
      options.purge
        ? `  notes deleted: ${deletedNotes}; run directory ${workspace.runDirectory} removed`
        : `  notes and run directory kept; recreate the workspace under the same name to see them again`,
    ];
    io.stdout(`${lines.join('\n')}\n`);
    return 0;
  } finally {
    carnet.close();
  }
}

export interface WorkspaceRenameOptions {
  dryRun?: boolean | undefined;
  isAlive?: IsAlive | undefined;
  now?: (() => Date) | undefined;
}

function moveLines(plan: RenamePlan): string[] {
  return plan.moves.map((move) => `  ${move.what}: ${move.from} → ${move.to}`);
}

function rowLine(plan: RenamePlan): string {
  const { sessions, notes, activeDays } = plan.rows;
  return `  Carnet: ${plural(sessions, 'session')}, ${plural(notes, 'note')}, ${plural(activeDays, 'active day')}`;
}

export function workspaceRename(
  from: string,
  to: string,
  io: Io,
  options: WorkspaceRenameOptions = {},
): number {
  const carnet = openWorkspaceCarnet(null, { env: io.env });
  try {
    const result = renameWorkspace(carnet.db, from, to, {
      env: io.env,
      dryRun: options.dryRun,
      isAlive: options.isAlive ?? processIsAlive,
      now: options.now,
    });
    if (options.dryRun) {
      const lines = [
        `would rename ${from} to ${to}:`,
        ...moveLines(result),
        ...treeList(result.trees),
        '  Claude Code project folder and trust entry, when they exist',
        rowLine(result),
        ...(result.running.length
          ? [
              `the real run would stop: ${plural(result.running.length, 'session')} running (${result.running.map((row) => row.name ?? row.id.slice(0, 8)).join(', ')})`,
            ]
          : []),
      ];
      io.stdout(`${lines.join('\n')}\n`);
      return 0;
    }
    const done = result as RenameResult;
    const lines = [
      `renamed ${from} to ${to}`,
      ...moveLines(done),
      ...treeList(done.trees),
      rowLine(done),
      `  paths rewritten: ${done.paths}`,
      `  trust entry ${done.trustMoved ? 'moved' : 'not found, unchanged'}`,
      `  backup: ${done.backup}`,
      ...done.warnings.map((warning) => `warning: ${warning}`),
      `Next: \`rucher resume <session> --ws ${to}\``,
    ];
    io.stdout(`${lines.join('\n')}\n`);
    return 0;
  } finally {
    carnet.close();
  }
}

export interface WorkspaceMergeOptions {
  dryRun?: boolean | undefined;
  yes?: boolean | undefined;
  edit?: boolean | undefined;
  isAlive?: IsAlive | undefined;
  now?: (() => Date) | undefined;
  // Absent when no terminal can answer.
  confirm?: ((question: string) => Promise<boolean>) | undefined;
  openEditor?: ((file: string) => number) | undefined;
}

function moveList(title: string, moves: { from: string; to: string }[]): string[] {
  if (!moves.length) return [];
  return [`  ${title}:`, ...moves.map((move) => `    ${move.from} → ${move.to}`)];
}

const TREE_KIND: Record<TreeMove['kind'], string> = {
  worktree: 'worktree',
  orphan: 'orphan worktree, no repo registers it, moved as is',
  clone: 'clone',
};

function treeList(trees: readonly TreeMove[]): string[] {
  if (!trees.length) return [];
  return [
    '  git trees, moved whole:',
    ...trees.map((tree) => {
      const what =
        tree.kind === 'worktree' ? `worktree of ${tree.repo}, repaired` : TREE_KIND[tree.kind];
      const held = tree.holders.length
        ? `, held by ${tree.holders.map((holder) => holder.name).join(', ')}`
        : '';
      return `    ${tree.path} → ${tree.to} (${what}${held})`;
    }),
  ];
}

function mergePlanLines(plan: MergePlan): string[] {
  const { sessions, notes, activeDays } = plan.rows;
  return [
    `  Carnet: ${plural(sessions, 'session')}, ${plural(activeDays, 'active day')}, ${plural(notes, 'note')}${notes ? ` numbered #${plan.firstNumber} to #${plan.lastNumber} in ${plan.into}` : ''}`,
    ...(plan.reposAdded.length ? [`  repos added: ${plan.reposAdded.join(', ')}`] : []),
    ...plan.reposRenamed.map(([from, into]) => `  repo ${from} is ${into} in ${plan.into}`),
    ...(plan.settingsConflicts.length
      ? [`  settings kept from ${plan.into}: ${plan.settingsConflicts.join(', ')}`]
      : []),
    `  ${plan.instructions} of ${plan.from} appended to ${plan.into}'s AGENTS.md under ## Ex-workspace ${plan.from}`,
    ...plan.repoInstructions.map(
      (move) =>
        `  repos/${basename(move.from)} of ${plan.from} appended to ${plan.into}'s repos/${basename(move.to)}`,
    ),
    `  Claude Code project folder of ${plan.from} merged into ${plan.into}'s (conversations, memory), trust entry dropped`,
    ...moveList('reports', plan.reports),
    ...moveList('sandboxes', plan.sandboxes),
    ...treeList(plan.trees),
    ...moveList('other files', plan.files),
    `  then ${plan.from}'s definition and run directory go to the backup folder`,
  ];
}

export async function workspaceMerge(
  from: string,
  into: string,
  io: Io,
  options: WorkspaceMergeOptions = {},
): Promise<number> {
  const carnet = openWorkspaceCarnet(null, { env: io.env });
  try {
    const isAlive = options.isAlive ?? processIsAlive;
    const plan = planWorkspaceMerge(carnet.db, from, into, { env: io.env, isAlive });
    const running = plan.running.length
      ? [
          `the real run would stop: ${plural(plan.running.length, 'session')} running (${plan.running.map((row) => row.name ?? row.id.slice(0, 8)).join(', ')})`,
        ]
      : [];
    io.stdout(
      `${[`merge ${from} into ${into}:`, ...mergePlanLines(plan), ...running].join('\n')}\n`,
    );
    if (options.dryRun) return 0;
    if (!options.yes) {
      if (!options.confirm) {
        throw new CliError(`merging deletes ${from}`, 'pass --yes to merge without a question');
      }
      if (!(await options.confirm(`Merge ${from} into ${into}? [y/N] `))) {
        io.stdout('nothing merged\n');
        return 1;
      }
    }
    const result = mergeWorkspaces(carnet.db, from, into, {
      env: io.env,
      isAlive,
      now: options.now,
    });
    const lines = [
      `merged ${from} into ${into}`,
      `  backup: ${result.backup}`,
      ...result.warnings.map((warning) => `warning: ${warning}`),
    ];
    io.stdout(`${lines.join('\n')}\n`);
    if (options.edit === false) return 0;
    const openEditor = options.openEditor ?? openEditorFor(io);
    if (openEditor(result.instructionsPath) !== 0) {
      io.stderr(
        `warning: ${editorCommand(io.env)} exited with an error; the appended instructions stay\n`,
      );
    }
    workspaceSync(io, { workspace: into });
    return 0;
  } finally {
    carnet.close();
  }
}

export function workspaceErrors(io: Io, run: () => number): number {
  try {
    return run();
  } catch (error) {
    if (error instanceof CliError) {
      io.stderr(`error: ${error.message}${error.hint ? `\n  ${error.hint}` : ''}\n`);
      return 1;
    }
    if (error instanceof CarnetError) {
      io.stderr(`error: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

export async function workspaceErrorsAsync(io: Io, run: () => Promise<number>): Promise<number> {
  try {
    return await run();
  } catch (error) {
    return workspaceErrors(io, () => {
      throw error;
    });
  }
}
