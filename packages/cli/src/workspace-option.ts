import {
  type Carnet,
  type Workspace,
  type WorkspaceResolution,
  openResolvedCarnet,
  requireWorkspace,
  resolveWorkspace,
} from '@rucher/carnet';
import { pickWorkspace, type WorkspaceChoice, workspaceChoices } from './commands/picker.ts';
import type { Io } from './io.ts';
import { CliError } from './session.ts';

export const workspaceArgument = {
  ws: {
    type: 'string',
    description: 'Workspace name (default: from RUCHER_WS or the run directory, else asked)',
  },
} as const;

export const workspaceNameArgument = {
  name: { type: 'positional', required: false, description: 'Workspace name, or --ws' },
} as const;

export function namedWorkspace(args: {
  name?: string | undefined;
  ws?: string | undefined;
}): string | undefined {
  if (args.name && args.ws && args.name !== args.ws) {
    throw new CliError(
      `Two workspaces given: ${args.name} and --ws ${args.ws}`,
      'pass the name or --ws, not both',
    );
  }
  return args.name || args.ws;
}

// citty drops a parent's arguments when it runs a named subcommand.
export function forwardWorkspace({ args }: { args: { ws?: string | undefined } }): void {
  if (args.ws) process.env.RUCHER_WS = args.ws;
}

export interface ChooseWorkspaceOptions {
  interactive?: boolean;
  choose?: (choices: readonly WorkspaceChoice[]) => Promise<string | undefined>;
}

// Asked before the command opens Carnet, which resolves synchronously: the choice goes through
// RUCHER_WS, so the command and anything it launches see it like the option.
export async function chooseWorkspace(
  io: Io,
  workspace: string | undefined,
  {
    interactive = process.stdin.isTTY === true && process.stderr.isTTY === true,
    choose = pickWorkspace,
  }: ChooseWorkspaceOptions = {},
): Promise<void> {
  if (workspace || !interactive) return;
  if (resolveWorkspace({ cwd: io.cwd, env: io.env }).workspace) return;
  const choices = workspaceChoices(io.env);
  if (choices.length === 0) return;
  const chosen = await choose(choices);
  if (chosen) io.env.RUCHER_WS = chosen;
}

// Said only when the directory picked the workspace, so a wrong guess is visible before it acts.
export function announceWorkspace(io: Io, resolution: WorkspaceResolution): void {
  if (resolution.workspace && resolution.origin === 'run-directory') {
    io.stderr(`workspace ${resolution.workspace.name} (from its run directory)\n`);
  }
}

export function openCliCarnet(io: Io, workspace?: string): Carnet {
  const { carnet, resolution } = openResolvedCarnet({ cwd: io.cwd, env: io.env, workspace });
  try {
    requireWorkspace(resolution.workspace);
  } catch (error) {
    carnet.close();
    throw error;
  }
  announceWorkspace(io, resolution);
  return carnet;
}

export function currentWorkspace(io: Io, workspace?: string): Workspace {
  const resolution = resolveWorkspace({ cwd: io.cwd, env: io.env, workspace });
  const found = requireWorkspace(resolution.workspace);
  announceWorkspace(io, resolution);
  return found;
}
