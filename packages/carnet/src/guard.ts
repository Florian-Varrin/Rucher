import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { AgentKind } from './agents.ts';
import { type GitCall, gitCalls } from './shell.ts';

export const GUARDED_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'Bash']);
const FILE_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit']);

export interface GuardInput {
  kind: AgentKind;
  toolName: string;
  filePath?: string | undefined;
  command?: string | undefined;
  cwd?: string | undefined;
  worktree?: string | null | undefined;
  // A research or plan agent's throwaway folder, where it may write, install and commit.
  sandbox?: string | null | undefined;
  // Claude Code's per-user temporary folders, where agents write their reports.
  scratchRoots: string[];
}

const PUBLISHING = new Set(['commit', 'push', 'stash']);
// stash list and show only read.
const READ_ONLY_STASH = new Set(['list', 'show']);

// The real path of the longest existing prefix, since a file about to be written doesn't exist yet
// and /tmp is a symlink on macOS.
function realish(path: string): string {
  const full = resolve(path);
  const parent = dirname(full);
  try {
    return realpathSync(full);
  } catch {
    return parent === full ? full : join(realish(parent), basename(full));
  }
}

function inside(path: string, folder: string): boolean {
  const rest = relative(realish(folder), realish(path));
  return rest === '' || (!rest.startsWith('..') && !isAbsolute(rest));
}

function absolute(path: string, cwd: string | undefined): string {
  if (path === '~' || path.startsWith('~/')) return join(homedir(), path.slice(1));
  return isAbsolute(path) ? path : resolve(cwd ?? '/', path);
}

function inScratch(path: string, input: GuardInput): boolean {
  return input.scratchRoots.some((root) => inside(path, root));
}

function writable(path: string, input: GuardInput): boolean {
  return inScratch(path, input) || (!!input.sandbox && inside(path, input.sandbox));
}

function publishing(call: GitCall): boolean {
  return (
    PUBLISHING.has(call.verb) && !(call.verb === 'stash' && READ_ONLY_STASH.has(call.sub ?? ''))
  );
}

function fileToolViolation(input: GuardInput, contract: string): string | undefined {
  if (input.kind === 'implement') {
    if (!input.worktree || !input.filePath) return undefined;
    const path = absolute(input.filePath, input.cwd);
    if (inside(path, input.worktree) || inScratch(path, input)) return undefined;
    return `${contract} limits writes to its worktree ${input.worktree}`;
  }
  if (input.filePath && writable(absolute(input.filePath, input.cwd), input)) return undefined;
  return input.sandbox
    ? `${contract} limits writes to its sandbox ${input.sandbox} and the scratchpad`
    : `${contract} is read-only: write only the report in the scratchpad`;
}

// Only exact checks: file paths and git publishing. Other shell writes are left to the contract,
// since no pattern catches them all.
export function guardToolCall(input: GuardInput): string | undefined {
  const contract = `the ${input.kind} contract`;
  if (FILE_TOOLS.has(input.toolName)) return fileToolViolation(input, contract);
  if (input.toolName !== 'Bash') return undefined;
  const calls = gitCalls(input.command ?? '', input.cwd).filter(publishing);
  if (calls.length === 0) return undefined;
  const sandbox = input.sandbox;
  if (!sandbox || input.kind === 'implement') {
    return `${contract} forbids git commit, push and stash: the human commits`;
  }
  if (calls.some((call) => call.verb === 'push')) return `${contract} forbids git push`;
  // A directory that can't be known can't be shown to be inside the sandbox.
  const confined = (dir: string | undefined) => dir !== undefined && inside(dir, sandbox);
  if (calls.every((call) => call.dirs.every(confined))) return undefined;
  return `${contract} allows git commit and stash only in its sandbox ${sandbox}`;
}

// Cold plugin agents may run without a Carnet row; their type names the kind.
export function kindOfAgentType(agentType: string | undefined): AgentKind | undefined {
  const match = /^rucher[\w-]*:(research|review)$/.exec(agentType ?? '');
  return match?.[1] as AgentKind | undefined;
}
