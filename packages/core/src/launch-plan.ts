import { RucherError } from '@rucher/protocol';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { Carnet } from './carnet.ts';
import type { Mode } from '@rucher/protocol';
import { type Interface, interfaceById, harnessLaunch } from './harnesses/registry.ts';
import { appendPromptFile } from './prompt/prompt.ts';
import { renderRunDirectory } from './render.ts';
import type { Session, SessionKind } from '@rucher/carnet';
import { repoNameFor } from './workspace/locate.ts';
import { isWorkspaceName, loadWorkspace, type Workspace } from './workspace/workspace.ts';

export type LaunchMode = 'new' | 'resume' | 'fork' | 'agent';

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
  sessionId?: string;
  parentId?: string;
  agentId?: string;
  name: string | null;
  cwd: string;
  dirs: string[];
  systemAppend: SystemAppend;
  env: Record<string, string>;
  model?: string;
  mcp: { rucher: McpServerEntry };
  // Only interactive sessions get the plugin: the server runs the hooks' work itself.
  pluginDirectory?: string;
  knownChildren?: string[];
}

export interface LaunchPlanInput {
  mode: LaunchMode;
  iface: Interface;
  workspace: Workspace | null;
  // The parent of a fork.
  session: Pick<Session, 'id' | 'name' | 'promptVersion'>;
  cwd: string;
  dirs: string[];
  systemAppend: SystemAppend;
  kind?: SessionKind | undefined;
  name?: string | null | undefined;
  agentId?: string | undefined;
  model?: string | undefined;
  knownChildren?: string[] | undefined;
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
  kind?: SessionKind,
): Record<string, string> {
  return {
    RUCHER_SESSION_ID: session.id,
    RUCHER_PROMPT_VERSION: promptVersion,
    RUCHER_SESSION_NAME: session.name ?? '',
    ...(workspace ? { RUCHER_WS: workspace.name } : {}),
    ...(kind ? { RUCHER_SESSION_KIND: kind } : {}),
  };
}

// An interactive session's server finds its session from the hooks; a server-run agent's is bound.
function rucherServer(input: LaunchPlanInput, server: boolean): McpServerEntry {
  return {
    command: input.injection.command,
    args: [...input.injection.args, 'mcp'],
    env: server
      ? {
          RUCHER_SESSION_ID: input.session.id,
          ...(input.agentId ? { RUCHER_AGENT_ID: input.agentId } : {}),
          ...(input.workspace ? { RUCHER_WS: input.workspace.name } : {}),
        }
      : {},
  };
}

export function buildLaunchPlan(input: LaunchPlanInput): LaunchPlan {
  const { mode, iface, session } = input;
  if (mode === 'agent' && !input.agentId) throw new TypeError('An agent launch needs an agent id');
  const fork = mode === 'fork';
  const name = input.name === undefined ? session.name : input.name;
  // A fork keeps its parent's system prompt snapshot, so the parent's rules are the ones in effect.
  const env = fork
    ? {
        ...launchEnv(input.workspace, session, session.promptVersion ?? '', input.kind),
        RUCHER_SESSION_NAME: name ?? '',
      }
    : launchEnv(input.workspace, session, input.systemAppend.version, input.kind);
  const server = iface.mode === 'server';
  return {
    mode,
    interface: iface.id,
    sessionMode: iface.mode,
    ...(fork ? { parentId: session.id } : { sessionId: session.id }),
    ...(input.agentId ? { agentId: input.agentId } : {}),
    name,
    cwd: input.cwd,
    dirs: input.dirs,
    systemAppend: input.systemAppend,
    env,
    ...(input.model ? { model: input.model } : {}),
    mcp: { rucher: rucherServer(input, server) },
    ...(server ? {} : { pluginDirectory: input.injection.pluginDirectory }),
    ...(input.knownChildren ? { knownChildren: input.knownChildren } : {}),
  };
}

// Settings directories apply only once the run directory is trusted, and never load the repos' CLAUDE.md.
function repoDirectories(workspace: Workspace | null): string[] {
  return (workspace?.repos ?? []).map((repo) => repo.path).filter((path) => existsSync(path));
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

// Harnesses store conversations per project directory, so a session only reopens from its original cwd.
function sessionDirectory(session: Session): string {
  if (session.cwd && existsSync(session.cwd)) return session.cwd;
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

export function prepareResume(
  carnet: Carnet,
  session: Session,
  env: NodeJS.ProcessEnv,
  options: { model?: string | undefined; injection: RucherInjection },
): PreparedResume {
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

function childrenOf(carnet: Carnet, parentId: string): Session[] {
  return carnet.sessions
    .list({ includeTemp: true, includeArchived: true })
    .filter((session) => session.parentId === parentId);
}

export function prepareFork(
  carnet: Carnet,
  parent: Session,
  options: PrepareForkOptions,
): LaunchPlan {
  checkForkOptions(carnet, options);
  const iface = interfaceById(parent.interface);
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
  return buildLaunchPlan({
    mode: 'fork',
    iface,
    workspace,
    session: parent,
    cwd,
    dirs: repoDirectories(workspace),
    systemAppend: appendPromptFile(workspace, parent, options.env),
    kind: options.active ? 'active' : 'temp',
    name: options.name ?? null,
    model: options.model,
    knownChildren: childrenOf(carnet, parent.id).map((session) => session.id),
    injection: options.injection,
  });
}

// The harness picks a fork's id, so the launcher finds it as the parent's new child.
function forkChild(carnet: Carnet, plan: LaunchPlan): Session | undefined {
  if (!plan.parentId) return undefined;
  const known = new Set(plan.knownChildren);
  return childrenOf(carnet, plan.parentId).find((session) => !known.has(session.id));
}

export function launchStarted(carnet: Carnet, plan: LaunchPlan): void {
  if (plan.sessionId) carnet.sessions.setStatus(plan.sessionId, 'running');
}

export function launchEnded(carnet: Carnet, plan: LaunchPlan): void {
  const id = plan.sessionId ?? forkChild(carnet, plan)?.id;
  if (id && carnet.sessions.get(id)) carnet.sessions.end(id);
}
