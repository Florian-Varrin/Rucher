import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { AgentKind } from './agents.ts';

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
  // Claude Code's per-session temporary folder, where agents write their reports.
  scratchRoot: string;
}

const PUBLISH_BASH = /\bgit\s+(?:-[Cc]\s+\S+\s+)*(commit|push|stash)\b/;
const PUSH_BASH = /\bgit\s+(?:-[Cc]\s+\S+\s+)*push\b/;
const GIT_DIRECTORY = /\bgit\s+(?:-c\s+\S+\s+)*-C\s+(\S+)/;
const LEADING_CD = /^\s*cd\s+([^\s;&|]+)\s*(?:&&|;)/;

function inside(path: string, folder: string): boolean {
  const rest = relative(resolve(folder), resolve(path));
  return rest === '' || (!rest.startsWith('..') && !isAbsolute(rest));
}

function absolute(path: string, cwd: string | undefined): string {
  if (path === '~' || path.startsWith('~/')) return join(homedir(), path.slice(1));
  return isAbsolute(path) ? path : resolve(cwd ?? '/', path);
}

function writable(path: string, input: GuardInput): boolean {
  return inside(path, input.scratchRoot) || (!!input.sandbox && inside(path, input.sandbox));
}

function gitDirectory(command: string, cwd: string | undefined): string {
  const lead = LEADING_CD.exec(command);
  const base = lead ? absolute(lead[1] ?? '', cwd) : (cwd ?? '/');
  const target = GIT_DIRECTORY.exec(command)?.[1];
  return target ? absolute(target, base) : base;
}

function fileToolViolation(input: GuardInput, contract: string): string | undefined {
  if (input.kind === 'implement') {
    if (!input.worktree || !input.filePath) return undefined;
    const path = absolute(input.filePath, input.cwd);
    if (inside(path, input.worktree) || inside(path, input.scratchRoot)) return undefined;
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
  const command = input.command ?? '';
  if (!PUBLISH_BASH.test(command)) return undefined;
  if (input.sandbox && input.kind !== 'implement') {
    if (PUSH_BASH.test(command)) return `${contract} forbids git push`;
    if (inside(gitDirectory(command, input.cwd), input.sandbox)) return undefined;
    return `${contract} allows git commit and stash only in its sandbox ${input.sandbox}`;
  }
  return `${contract} forbids git commit, push and stash: the human commits`;
}

// Cold plugin agents may run without a Carnet row; their type names the kind.
export function kindOfAgentType(agentType: string | undefined): AgentKind | undefined {
  const match = /^rucher[\w-]*:(research|review)$/.exec(agentType ?? '');
  return match?.[1] as AgentKind | undefined;
}
