import { rucherPaths } from '@rucher/system';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { Carnet } from './carnet.ts';
import { lenientSetting } from '@rucher/config';
import type { Workspace } from './workspace/workspace.ts';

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

export function worktreeCommand(input: WorktreeNameInput): string {
  const leaf = `${input.name}-${input.suffix}`;
  const branch = `${input.prefix}${input.label}/${leaf}`;
  const path = input.runDirectory
    ? join(input.runDirectory, 'worktrees', input.label, leaf)
    : `<scratchpad>/worktrees/${input.label}/${leaf}`;
  return `git worktree add -b ${branch} ${path} ${input.base ?? '<base>'}`;
}

export function branchPrefix(env: NodeJS.ProcessEnv, workspace: Workspace | null): string {
  const prefix = lenientSetting(rucherPaths(env).config, workspace, 'branches.prefix');
  return typeof prefix === 'string' ? prefix : DEFAULT_BRANCH_PREFIX;
}

export function worktreeCommandFor(
  carnet: Carnet,
  session: string,
  name: string,
  base?: string,
): string {
  const row = carnet.sessions.get(session);
  return worktreeCommand({
    prefix: branchPrefix(carnet.env, carnet.workspace),
    label: row ? sessionLabel(row) : session.slice(0, 8),
    name,
    suffix: worktreeSuffix(),
    runDirectory: carnet.workspace?.runDirectory,
    base,
  });
}

export function worktreeRequired(kind: string, command: string): string {
  return `${kind} works in a worktree. When the human allows one, create it from the repo (${command}) and call again with worktree: its path; otherwise worktree: false`;
}
