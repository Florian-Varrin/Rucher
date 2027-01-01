import {
  type ChooseRunInput,
  chooseRun,
  harnessOffText,
  harnessRefusal,
  requireRun,
} from '@rucher/config';
import {
  DEFAULT_HARNESS,
  type Effort,
  type HarnessId,
  type MethodResult,
  RucherError,
} from '@rucher/protocol';
import { configLevels, resolvedConfig } from './config.ts';
import { type HarnessCatalogue, modelOffer, servedHarnessIds } from './harnesses/served.ts';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { checkDetached, localProcesses, type ProcessProbe } from './attach.ts';
import type { Carnet } from './carnet.ts';
import type { Mode } from '@rucher/protocol';
import { exists, readFile } from '@rucher/system';
import {
  DEFAULT_INTERFACE,
  type Interface,
  interfaceById,
  harnessLaunch,
  sessionFiles,
} from './harnesses/registry.ts';
import { findHarnessDialect } from '@rucher/render';
import { contextAppend, workspaceContext } from './context-files.ts';
import { appendPromptFile } from './prompt/prompt.ts';
import { renderRunDirectory } from './render.ts';
import type { Session, SessionKind } from '@rucher/carnet';
import { repoNameFor } from './workspace/locate.ts';
import { isWorkspaceName, loadWorkspace, type Workspace } from './workspace/workspace.ts';

export type LaunchMode = 'new' | 'resume' | 'fork';

export interface SystemAppend {
  path: string;
  version: string;
}

export interface McpServerEntry {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** How to start this rucher, and where its harness plugin is: the launcher injects both. */
export interface RucherInjection {
  command: string;
  args: string[];
  pluginDirectory: string;
}

export interface LaunchPlan {
  mode: LaunchMode;
  interface: string;
  sessionMode: Mode;
  sessionId: string;
  parentId?: string;
  name: string | null;
  cwd: string;
  dirs: string[];
  systemAppend: SystemAppend;
  env: Record<string, string>;
  model?: string;
  mcp: { rucher: McpServerEntry };
  // Only interactive sessions get the plugin: the server runs the hooks' work itself.
  pluginDirectory?: string;
}

export interface LaunchPlanInput {
  mode: LaunchMode;
  iface: Interface;
  workspace: Workspace | null;
  session: Pick<Session, 'id' | 'name' | 'promptVersion'>;
  parentId?: string | undefined;
  cwd: string;
  dirs: string[];
  systemAppend: SystemAppend;
  model?: string | undefined;
  injection: RucherInjection;
}

// Hints are run from anywhere, where the directory no longer picks the workspace.
export function withWorkspace(command: string, workspace: string | null | undefined): string {
  return workspace ? `${command} --ws ${workspace}` : command;
}

function launchEnv(
  workspace: Workspace | null,
  session: Pick<Session, 'id' | 'name'>,
  promptVersion: string,
): Record<string, string> {
  return {
    RUCHER_SESSION_ID: session.id,
    RUCHER_PROMPT_VERSION: promptVersion,
    RUCHER_SESSION_NAME: session.name ?? '',
    ...(workspace ? { RUCHER_WS: workspace.name } : {}),
  };
}

// The stdio server finds its session from what the hooks recorded.
function rucherMcp(injection: RucherInjection): McpServerEntry {
  return { command: injection.command, args: [...injection.args, 'mcp'], env: {} };
}

export function buildLaunchPlan(input: LaunchPlanInput): LaunchPlan {
  const { mode, iface, session } = input;
  if (mode === 'fork' && !input.parentId) throw new TypeError('A fork launch needs its parent');
  // A fork keeps its parent's system prompt snapshot, so the parent's rules are the ones in effect.
  const promptVersion =
    mode === 'fork' ? (session.promptVersion ?? '') : input.systemAppend.version;
  const server = iface.mode === 'server';
  return {
    mode,
    interface: iface.id,
    sessionMode: iface.mode,
    sessionId: session.id,
    ...(input.parentId ? { parentId: input.parentId } : {}),
    name: session.name,
    cwd: input.cwd,
    dirs: input.dirs,
    systemAppend: input.systemAppend,
    env: launchEnv(input.workspace, session, promptVersion),
    ...(input.model ? { model: input.model } : {}),
    mcp: { rucher: rucherMcp(input.injection) },
    ...(server ? {} : { pluginDirectory: input.injection.pluginDirectory }),
  };
}

// Settings directories apply only once the run directory is trusted, and never load the repos' CLAUDE.md.
function repoDirectories(workspace: Workspace | null): string[] {
  return (workspace?.repos ?? []).map((repo) => repo.path).filter((path) => exists(path));
}

function sessionWorkspace(
  carnet: Carnet,
  session: Session,
  env: NodeJS.ProcessEnv,
): Workspace | null {
  if (!isWorkspaceName(session.workspace)) return null;
  return carnet.workspace?.name === session.workspace
    ? carnet.workspace
    : loadWorkspace(session.workspace, env);
}

// Rendering first recreates a missing run directory, the usual cwd of a workspace session.
function prepareSession(
  carnet: Carnet,
  session: Session,
  env: NodeJS.ProcessEnv,
): Workspace | null {
  const workspace = sessionWorkspace(carnet, session, env);
  if (workspace) renderRunDirectory(workspace, { env, interface: session.interface });
  return workspace;
}

function sessionLabel(session: Pick<Session, 'id' | 'name'>): string {
  return session.name ?? session.id.slice(0, 8);
}

function refuseOffInterface(
  env: NodeJS.ProcessEnv,
  workspace: Workspace | null,
  iface: Interface,
): void {
  const harness = iface.harness;
  if (!harness) return;
  if (
    resolvedConfig(env, workspace, { strict: false }).values.get(`harness.${harness}.enabled`) ===
    false
  ) {
    throw new RucherError('HARNESS_UNAVAILABLE', harnessOffText(harness));
  }
}

// Harnesses store conversations per project directory, so a session only reopens from its original cwd.
function sessionDirectory(session: Session): string {
  if (session.cwd && exists(session.cwd)) return session.cwd;
  throw new RucherError(
    'SESSION_CWD_MISSING',
    `The directory of session ${sessionLabel(session)} no longer exists: ${session.cwd ?? 'none recorded'}`,
  );
}

export interface PrepareNewOptions {
  kind: SessionKind;
  name?: string | undefined;
  // Where the launch was asked from, to record the repo it belongs to.
  repoCwd: string;
  env: NodeJS.ProcessEnv;
  model?: string | undefined;
  injection: RucherInjection;
}

export function prepareNew(carnet: Carnet, options: PrepareNewOptions): LaunchPlan {
  if (options.kind === 'active' && !options.name) {
    throw new RucherError(
      'SESSION_NAME_REQUIRED',
      'An active session needs a name',
      withWorkspace('rucher new <name>', carnet.workspace?.name),
    );
  }
  const workspace = carnet.requireWorkspace();
  refuseOffInterface(options.env, workspace, interfaceById(DEFAULT_INTERFACE));
  const session = carnet.sessions.create({
    id: randomUUID(),
    kind: options.kind,
    name: options.name,
    cwd: workspace.runDirectory,
    repo: repoNameFor(workspace, options.repoCwd),
  });
  const iface = interfaceById(session.interface);
  renderRunDirectory(workspace, { env: options.env, interface: session.interface });
  return buildLaunchPlan({
    mode: 'new',
    iface,
    workspace,
    session,
    cwd: workspace.runDirectory,
    dirs: repoDirectories(workspace),
    systemAppend: appendPromptFile(workspace, session, options.env),
    model: options.model,
    injection: options.injection,
  });
}

export interface PreparedResume {
  plan: LaunchPlan;
  notices: string[];
}

// Resolves the age first, so every entry point refuses the same sessions.
function refuseArchived(carnet: Carnet, current: Session): void {
  carnet.sessions.sweepAged();
  const session = carnet.sessions.require(current.id);
  if (session.archivedAt === null) return;
  throw new RucherError(
    'SESSION_ARCHIVED',
    `Session ${sessionLabel(session)} is archived: it was cleaned and cannot be resumed`,
    withWorkspace('rucher sessions --all', session.workspace),
  );
}

export function prepareResume(
  carnet: Carnet,
  session: Session,
  env: NodeJS.ProcessEnv,
  options: { model?: string | undefined; injection: RucherInjection },
): PreparedResume {
  refuseArchived(carnet, session);
  refuseOffInterface(env, sessionWorkspace(carnet, session, env), interfaceById(session.interface));
  const workspace = prepareSession(carnet, session, env);
  const cwd = sessionDirectory(session);
  const systemAppend = appendPromptFile(workspace, session, env);
  const iface = interfaceById(session.interface);
  const fresh = !harnessLaunch(iface.id).hasConversation(session, env);
  return {
    plan: buildLaunchPlan({
      mode: fresh ? 'new' : 'resume',
      iface,
      workspace,
      session,
      cwd,
      dirs: repoDirectories(workspace),
      systemAppend,
      model: options.model,
      injection: options.injection,
    }),
    notices: fresh ? [`no conversation yet for ${sessionLabel(session)}: starting it\n`] : [],
  };
}

export interface PrepareForkOptions {
  name?: string | undefined;
  active?: boolean | undefined;
  env: NodeJS.ProcessEnv;
  model?: string | undefined;
  injection: RucherInjection;
}

export function checkForkOptions(
  carnet: Carnet,
  options: Pick<PrepareForkOptions, 'name' | 'active'>,
): void {
  if (options.active && !options.name) {
    throw new RucherError(
      'SESSION_NAME_REQUIRED',
      'An active fork needs a name',
      withWorkspace('rucher fork <session> <name> --active', carnet.workspace?.name),
    );
  }
  if (options.name && carnet.sessions.byName(options.name)) {
    throw new RucherError('SESSION_NAME_TAKEN', `A session named "${options.name}" already exists`);
  }
}

// The launcher picks the fork's id, so its row exists, and is attached, before the harness starts.
export function prepareFork(
  carnet: Carnet,
  parent: Session,
  options: PrepareForkOptions,
): LaunchPlan {
  checkForkOptions(carnet, options);
  const iface = interfaceById(parent.interface);
  refuseOffInterface(options.env, sessionWorkspace(carnet, parent, options.env), iface);
  if (!harnessLaunch(iface.id).hasConversation(parent, options.env)) {
    const label = sessionLabel(parent);
    throw new RucherError(
      'NO_CONVERSATION',
      `Session ${label} has no conversation yet, nothing to fork`,
      withWorkspace(`rucher resume ${label}`, parent.workspace),
    );
  }
  const workspace = prepareSession(carnet, parent, options.env);
  const cwd = sessionDirectory(parent);
  const systemAppend = appendPromptFile(workspace, parent, options.env);
  const fork = carnet.sessions.create({
    id: randomUUID(),
    kind: options.active ? 'active' : 'temp',
    name: options.name ?? null,
    cwd,
    repo: parent.repo,
    interface: parent.interface,
    parentId: parent.id,
    promptVersion: parent.promptVersion,
  });
  return buildLaunchPlan({
    mode: 'fork',
    iface,
    workspace,
    session: fork,
    parentId: parent.id,
    cwd,
    dirs: repoDirectories(workspace),
    systemAppend,
    model: options.model,
    injection: options.injection,
  });
}

/** What a harness adapter needs to run a session's main in the server. */
export interface ServerStart {
  session: Session;
  cwd: string;
  dirs: string[];
  systemAppend: string;
  // Where the main may write: the run directory and the repos.
  roots: string[];
  // false: the harness has no conversation to resume yet.
  resume: boolean;
}

export interface PrepareServerNewOptions {
  kind: SessionKind;
  name?: string | undefined;
  harness: string;
  model?: string | undefined;
  effort?: string | undefined;
  env: NodeJS.ProcessEnv;
}

// The workspace's notes for a harness that no file of the run directory brings them to.
function harnessNotes(workspace: Workspace, harness: string | null): string {
  const dialect = findHarnessDialect(harness);
  if (!dialect?.appendsRepoContext) return '';
  const context = workspaceContext(workspace, {
    nativeFiles: dialect.nativeInstructionFiles,
    harness: dialect.id,
    workspaceText: false,
  });
  return contextAppend({ ...context, repos: [] }, { workspace: true, repoFiles: false });
}

function serverStart(
  workspace: Workspace,
  session: Session,
  env: NodeJS.ProcessEnv,
  resume: boolean,
): ServerStart {
  // The harness runs in the run directory as its own interactive interface would.
  renderRunDirectory(workspace, { env });
  const dirs = repoDirectories(workspace);
  const append = appendPromptFile(workspace, session, env);
  const notes = harnessNotes(workspace, session.harness);
  return {
    session,
    cwd: workspace.runDirectory,
    dirs,
    systemAppend: [readFile(append.path), notes].filter(Boolean).join('\n'),
    roots: [workspace.runDirectory, ...dirs],
    resume,
  };
}

export interface SessionRunInput {
  harness?: HarnessId | undefined;
  model?: string | undefined;
  effort?: Effort | undefined;
  env: NodeJS.ProcessEnv;
  catalogue: (harness: string) => HarnessCatalogue;
}

function sessionRunInput(
  carnet: Carnet,
  { harness, model, effort, env, catalogue }: SessionRunInput,
): ChooseRunInput {
  return {
    kind: 'session',
    context: 'cold',
    said: { harness, model, effort },
    interface: 'rucher',
    // A broken config must not keep the user from the session that can fix it.
    config: configLevels(env, carnet.requireWorkspace(), { strict: false }),
    catalogue,
  };
}

/** A new session's harness, model and effort, chosen as an agent's are. */
export function chooseSessionRun(
  carnet: Carnet,
  input: SessionRunInput,
): { harness: string; model?: string | undefined; effort?: Effort | undefined } {
  const run = requireRun(chooseRun(sessionRunInput(carnet, input)));
  const untaken = run.issues.find((issue) => issue.type === 'untaken-effort');
  // Only what was said is refused: a configured effort is set aside.
  if (untaken && input.effort) throw new RucherError(untaken.code, untaken.message);
  return {
    harness: run.harness ?? DEFAULT_HARNESS,
    model: run.model,
    effort: untaken ? undefined : run.effort,
  };
}

/** What a new session would run on, and what it can be given instead. */
export function sessionRunChoices(
  carnet: Carnet,
  input: SessionRunInput,
): MethodResult<'session.choices'> {
  const asked = sessionRunInput(carnet, input);
  const run = chooseRun(asked);
  const harness = (run.harness ?? DEFAULT_HARNESS) as HarnessId;
  const catalogue = input.catalogue(harness);
  const models = catalogue.models ?? [];
  const { taken, unheld } = modelOffer(catalogue, input, { model: run.model, cold: true });
  const untaken = run.issues.some((issue) => issue.type === 'untaken-effort');
  const unsaid = { ...asked, said: {} };
  return {
    harness,
    model: run.model ?? null,
    effort: untaken ? null : (run.effort ?? null),
    models: models.map(({ id, label, default: isDefault }) => ({
      id,
      ...(label ? { label } : {}),
      ...(isDefault ? { default: true } : {}),
    })),
    efforts: [...(taken ?? [])],
    ...(unheld.length ? { unheld } : {}),
    harnesses: servedHarnessIds().map((id) => {
      const reason = harnessRefusal(unsaid, id);
      return { id: id as HarnessId, ...(reason ? { unavailable: reason } : {}) };
    }),
  };
}

export function prepareServerNew(carnet: Carnet, options: PrepareServerNewOptions): ServerStart {
  if (options.kind === 'active' && !options.name) {
    throw new RucherError('SESSION_NAME_REQUIRED', 'An active session needs a name');
  }
  const workspace = carnet.requireWorkspace();
  const session = carnet.sessions.create({
    id: randomUUID(),
    kind: options.kind,
    name: options.name,
    cwd: workspace.runDirectory,
    interface: 'rucher',
    harness: options.harness,
    model: options.model,
    effort: options.effort,
  });
  return serverStart(workspace, session, options.env, false);
}

export function prepareServerResume(
  carnet: Carnet,
  session: Session,
  env: NodeJS.ProcessEnv,
): ServerStart {
  refuseArchived(carnet, session);
  if (interfaceById(session.interface).mode !== 'server') {
    const label = sessionLabel(session);
    throw new RucherError(
      'INTERFACE_MISMATCH',
      `Session ${label} runs in the ${session.interface} interface, not the Rucher server`,
      withWorkspace(`rucher resume ${label}`, session.workspace),
    );
  }
  const workspace = sessionWorkspace(carnet, session, env);
  if (!workspace) {
    throw new RucherError('NO_WORKSPACE', `Session ${sessionLabel(session)} has no workspace`);
  }
  sessionDirectory(session);
  const files = sessionFiles(session);
  // A harness with no files to look for has one as soon as it named it.
  const resume = files ? files.hasConversation(session, env) : session.harnessRef !== null;
  return serverStart(workspace, session, env, resume);
}

export interface TakeOverOptions {
  // The harness the server runs: the session's conversation must be one it can resume.
  harness: string;
  env: NodeJS.ProcessEnv;
  probe?: ProcessProbe | undefined;
}

// A detached terminal session moves to the server: same conversation.
export function prepareServerTakeOver(
  carnet: Carnet,
  session: Session,
  options: TakeOverOptions,
): ServerStart {
  if (interfaceById(session.interface).mode === 'server') {
    return prepareServerResume(carnet, session, options.env);
  }
  const label = sessionLabel(session);
  const resume = withWorkspace(`rucher resume ${label}`, session.workspace);
  if (session.harness !== options.harness) {
    throw new RucherError(
      'INTERFACE_MISMATCH',
      `Session ${label} runs on ${session.harness ?? 'another harness'}, not ${options.harness}, the harness of the Rucher server`,
      resume,
    );
  }
  const workspace = sessionWorkspace(carnet, session, options.env);
  if (!workspace) {
    throw new RucherError('NO_WORKSPACE', `Session ${label} has no workspace`);
  }
  if (session.cwd && resolve(session.cwd) !== resolve(workspace.runDirectory)) {
    throw new RucherError(
      'INTERFACE_MISMATCH',
      `Session ${label} runs in ${session.cwd}; the server runs sessions in the workspace's run directory`,
      resume,
    );
  }
  const probe = options.probe ?? localProcesses(options.env);
  const moved = carnet.sessions.setInterface(session.id, 'rucher', options.harness, (current) => {
    checkDetached(current, probe);
    if (!current.attachedTo && current.harnessPid !== null && probe.alive(current.harnessPid)) {
      throw new RucherError(
        'ATTACHED',
        `Session ${label} is still open in process ${current.harnessPid}`,
        'quit it there first',
      );
    }
  });
  return prepareServerResume(carnet, moved, options.env);
}

export function launchStarted(carnet: Carnet, plan: LaunchPlan): void {
  carnet.sessions.setStatus(plan.sessionId, 'running');
}

// A launch whose process never started: the row it created goes, a resumed session stays.
export function launchAbandoned(carnet: Carnet, plan: LaunchPlan): void {
  if (plan.mode !== 'resume' && carnet.sessions.get(plan.sessionId)) {
    carnet.sessions.discard(plan.sessionId);
  }
}

export function launchEnded(carnet: Carnet, plan: LaunchPlan): void {
  if (carnet.sessions.get(plan.sessionId)) carnet.sessions.end(plan.sessionId);
}
