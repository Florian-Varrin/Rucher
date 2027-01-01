import { rucherPaths } from '@rucher/system';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { Carnet } from '../carnet.ts';
import { lenientSetting } from '@rucher/config';
import type { Workspace } from '../workspace/workspace.ts';

export const DEFAULT_BRANCH_PREFIX = 'rucher/';

const SUFFIX_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

// An agent name is reusable once its agent closes, so a random suffix keeps branches apart.
export function worktreeSuffix(): string {
  return [...randomBytes(4)].map((byte) => SUFFIX_ALPHABET[byte % SUFFIX_ALPHABET.length]).join('');
}

export function sessionLabel(session: { id: string; name: string | null }): string {
  const label = (session.name ?? session.id.slice(0, 8))
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  return label || session.id.slice(0, 8);
}

export interface WorktreeNameInput {
  prefix: string;
  label: string;
  name: string;
  suffix: string;
  // The workspace's run directory; outside a workspace, the scratchpad.
  runDirectory?: string | undefined;
  base?: string | undefined;
}

export interface WorktreePlace {
  branch: string;
  path: string;
}

export function worktreePlace(input: WorktreeNameInput): WorktreePlace {
  const leaf = `${input.name}-${input.suffix}`;
  return {
    branch: `${input.prefix}${input.label}/${leaf}`,
    path: input.runDirectory
      ? join(input.runDirectory, 'worktrees', input.label, leaf)
      : `<scratchpad>/worktrees/${input.label}/${leaf}`,
  };
}

export function worktreeCommand(input: WorktreeNameInput): string {
  const { branch, path } = worktreePlace(input);
  return `git worktree add -b ${branch} ${path} ${input.base ?? '<base>'}`;
}

export function branchPrefix(env: NodeJS.ProcessEnv, workspace: Workspace | null): string {
  const paths = rucherPaths(env);
  const prefix = lenientSetting(paths.config, workspace, 'branches.prefix', paths.state);
  return typeof prefix === 'string' ? prefix : DEFAULT_BRANCH_PREFIX;
}

function worktreeNameFor(
  carnet: Carnet,
  session: string,
  name: string,
  base?: string,
): WorktreeNameInput {
  const row = carnet.sessions.get(session);
  return {
    prefix: branchPrefix(carnet.env, carnet.workspace),
    label: row ? sessionLabel(row) : session.slice(0, 8),
    name,
    suffix: worktreeSuffix(),
    runDirectory: carnet.workspace?.runDirectory,
    base,
  };
}

export function worktreeCommandFor(
  carnet: Carnet,
  session: string,
  name: string,
  base?: string,
): string {
  return worktreeCommand(worktreeNameFor(carnet, session, name, base));
}

export function worktreePlaceFor(carnet: Carnet, session: string, name: string): WorktreePlace {
  return worktreePlace(worktreeNameFor(carnet, session, name));
}

export function integratedRequired(kind: string, command: string, base: string): string {
  return `${kind} works in a worktree that starts from what the checkout holds, uncommitted work included. When the human allows one, create it from the repo (${command}) and call again with isolated: its path and base_commit: ${base}`;
}

export function worktreeRequired(kind: string, command: string): string {
  return `${kind} works in a worktree. When the human allows one, create it from the repo (${command}) and call again with isolated: its path; otherwise isolated: false`;
}
