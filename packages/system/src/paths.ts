import { homedir, userInfo } from 'node:os';
import { isAbsolute, join } from 'node:path';

// Anything with a run directory: a workspace, or a test's stand-in.
export interface RunDirectoryOwner {
  runDirectory: string;
}

export interface RucherPaths {
  config: string;
  data: string;
  state: string;
  run: string;
}

// The XDG spec says relative values must be ignored.
function xdgDirectory(value: string | undefined, fallback: string): string {
  return value && isAbsolute(value) ? value : fallback;
}

export function rucherPaths(env: NodeJS.ProcessEnv = process.env): RucherPaths {
  if (env.RUCHER_HOME) {
    const home = env.RUCHER_HOME;
    return {
      config: join(home, 'config'),
      data: join(home, 'data'),
      state: join(home, 'state'),
      run: join(home, 'run'),
    };
  }
  const home = env.HOME || homedir();
  const state = join(xdgDirectory(env.XDG_STATE_HOME, join(home, '.local', 'state')), 'rucher');
  return {
    config: join(xdgDirectory(env.XDG_CONFIG_HOME, join(home, '.config')), 'rucher'),
    data: join(xdgDirectory(env.XDG_DATA_HOME, join(home, '.local', 'share')), 'rucher'),
    state,
    run:
      env.XDG_RUNTIME_DIR && isAbsolute(env.XDG_RUNTIME_DIR)
        ? join(env.XDG_RUNTIME_DIR, 'rucher')
        : join(state, 'run'),
  };
}

export function databasePath(env?: NodeJS.ProcessEnv): string {
  return join(rucherPaths(env).data, 'carnet.db');
}

function accountHome(): string | undefined {
  try {
    return userInfo().homedir;
  } catch {
    // A container's user may have no account entry.
    return undefined;
  }
}

/** Where the user's own database lives: RUCHER_HOME, a test's folder, never counts. */
export function realDatabasePaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = accountHome();
  return [
    databasePath({ ...env, RUCHER_HOME: undefined }),
    ...(home ? [databasePath({ HOME: home })] : []),
  ];
}

// Windows has no Unix sockets: a per-user named pipe stands in.
export function serverSocketPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'win32') {
    return `\\\\.\\pipe\\rucher-server-${env.USERNAME || userInfo().username}`;
  }
  return join(rucherPaths(env).run, 'server.sock');
}

/** Where the server and the commands of its agents ask and answer each other. */
export function commandsDirectory(env: NodeJS.ProcessEnv = process.env): string {
  return join(rucherPaths(env).run, 'commands');
}

export function workspacesDirectory(env?: NodeJS.ProcessEnv): string {
  return join(rucherPaths(env).config, 'workspaces');
}

export function workspaceDefinition(name: string, env?: NodeJS.ProcessEnv): string {
  return join(workspacesDirectory(env), name);
}

export function defaultRunDirectory(name: string, env?: NodeJS.ProcessEnv): string {
  return join(rucherPaths(env).data, 'workspaces', name);
}

export function promptsDirectory(env?: NodeJS.ProcessEnv): string {
  return join(rucherPaths(env).state, 'prompts');
}

export function corePromptPath(env?: NodeJS.ProcessEnv): string {
  return join(rucherPaths(env).config, 'prompt.md');
}

export function reportsDirectory(workspace: RunDirectoryOwner): string {
  return join(workspace.runDirectory, 'reports');
}

// What a review that targets no agent reads, per reviewing agent.
export function reviewTargetDirectory(workspace: RunDirectoryOwner, agentId: number): string {
  return join(workspace.runDirectory, 'targets', String(agentId));
}

export function notesDirectory(workspace: RunDirectoryOwner): string {
  return join(workspace.runDirectory, 'notes');
}

export function notesPath(
  workspace: RunDirectoryOwner,
  agentName: string,
  agentId: number,
): string {
  return join(notesDirectory(workspace), `${agentName}-${agentId}.md`);
}

export function sandboxesDirectory(workspace: RunDirectoryOwner): string {
  return join(workspace.runDirectory, 'sandboxes');
}

export function worktreesDirectory(workspace: RunDirectoryOwner): string {
  return join(workspace.runDirectory, 'worktrees');
}

// The id keeps a reused name, or the same name in another session, from overwriting a report.
export function reportPath(
  workspace: RunDirectoryOwner,
  agentName: string,
  agentId: number,
): string {
  return join(reportsDirectory(workspace), `${agentName}-${agentId}.md`);
}

export function backupsDirectory(env?: NodeJS.ProcessEnv): string {
  return join(rucherPaths(env).state, 'backups');
}

export function backupFolder(
  operation: string,
  name: string,
  at: Date,
  env?: NodeJS.ProcessEnv,
): string {
  const stamp = at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  return join(backupsDirectory(env), `${stamp}-${operation}-${name}`);
}
