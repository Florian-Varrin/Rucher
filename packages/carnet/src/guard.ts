import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Agent, AgentKind } from './agents.ts';
import { LAUNCH_TOOLS, launchVerdict } from './launch.ts';
import { type GitCall, gitCalls } from './shell.ts';

export const GUARDED_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'Bash']);
const FILE_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit']);

// read-only writes only its scratchpad and sandbox, worktree only its worktree, and main is the
// human's own session, where only launches are checked.
export type Access = 'read-only' | 'worktree' | 'main';

export const KIND_ACCESS: Readonly<Record<AgentKind, Access>> = {
  research: 'read-only',
  plan: 'read-only',
  review: 'read-only',
  implement: 'worktree',
};

export interface ToolCall {
  tool: string;
  filePath?: string | undefined;
  command?: string | undefined;
  cwd?: string | undefined;
  subagentType?: string | undefined;
}

export interface CallContext {
  // Names the broken rule in deny reasons, like "the plan contract".
  label: string;
  worktree?: string | null | undefined;
  // A read-only agent's throwaway folder, where it may write, install and commit.
  sandbox?: string | null | undefined;
  // Claude Code's per-user temporary folders, where agents write their reports.
  scratchRoots: string[];
  launch?: { named?: Agent | undefined; pendingPlan?: Agent | undefined } | undefined;
}

export type DenyRule =
  | 'write-read-only'
  | 'write-outside-sandbox'
  | 'write-outside-worktree'
  | 'git-publish'
  | 'git-push'
  | 'git-outside-sandbox'
  | 'plan-mode'
  | 'built-in-plan'
  | 'launch-type';

export type Verdict = { allow: true } | { allow: false; rule: DenyRule; reason: string };

export const ALLOW: Verdict = { allow: true };

export function deny(rule: DenyRule, reason: string): Verdict {
  return { allow: false, rule, reason };
}

export function denyReason(verdict: Verdict): string | undefined {
  return verdict.allow ? undefined : verdict.reason;
}

export interface GuardInput {
  kind: AgentKind;
  toolName: string;
  filePath?: string | undefined;
  command?: string | undefined;
  cwd?: string | undefined;
  worktree?: string | null | undefined;
  sandbox?: string | null | undefined;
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

function inScratch(path: string, ctx: CallContext): boolean {
  return ctx.scratchRoots.some((root) => inside(path, root));
}

function writable(path: string, ctx: CallContext): boolean {
  return inScratch(path, ctx) || (!!ctx.sandbox && inside(path, ctx.sandbox));
}

function publishing(call: GitCall): boolean {
  return (
    PUBLISHING.has(call.verb) && !(call.verb === 'stash' && READ_ONLY_STASH.has(call.sub ?? ''))
  );
}

function fileToolVerdict(access: Access, call: ToolCall, ctx: CallContext): Verdict {
  if (access === 'worktree') {
    if (!ctx.worktree || !call.filePath) return ALLOW;
    const path = absolute(call.filePath, call.cwd);
    if (inside(path, ctx.worktree) || inScratch(path, ctx)) return ALLOW;
    return deny(
      'write-outside-worktree',
      `${ctx.label} limits writes to its worktree ${ctx.worktree}`,
    );
  }
  if (call.filePath && writable(absolute(call.filePath, call.cwd), ctx)) return ALLOW;
  return ctx.sandbox
    ? deny(
        'write-outside-sandbox',
        `${ctx.label} limits writes to its sandbox ${ctx.sandbox} and the scratchpad`,
      )
    : deny('write-read-only', `${ctx.label} is read-only: write only the report in the scratchpad`);
}

// Only exact checks: file paths and git publishing. Other shell writes are left to the contract,
// since no pattern catches them all.
function bashVerdict(access: Access, call: ToolCall, ctx: CallContext): Verdict {
  const calls = gitCalls(call.command ?? '', call.cwd).filter(publishing);
  if (calls.length === 0) return ALLOW;
  const sandbox = ctx.sandbox;
  if (!sandbox || access === 'worktree') {
    return deny(
      'git-publish',
      `${ctx.label} forbids git commit, push and stash: the human commits`,
    );
  }
  if (calls.some((git) => git.verb === 'push')) {
    return deny('git-push', `${ctx.label} forbids git push`);
  }
  // A directory that can't be known can't be shown to be inside the sandbox.
  const confined = (dir: string | undefined) => dir !== undefined && inside(dir, sandbox);
  if (calls.every((git) => git.dirs.every(confined))) return ALLOW;
  return deny(
    'git-outside-sandbox',
    `${ctx.label} allows git commit and stash only in its sandbox ${sandbox}`,
  );
}

export function checkToolCall(access: Access, call: ToolCall, ctx: CallContext): Verdict {
  if (access === 'main') {
    if (!LAUNCH_TOOLS.has(call.tool) || !ctx.launch) return ALLOW;
    return launchVerdict({ toolName: call.tool, subagentType: call.subagentType, ...ctx.launch });
  }
  if (FILE_TOOLS.has(call.tool)) return fileToolVerdict(access, call, ctx);
  if (call.tool === 'Bash') return bashVerdict(access, call, ctx);
  return ALLOW;
}

export function guardToolCall(input: GuardInput): string | undefined {
  const { kind, toolName, filePath, command, cwd, ...rest } = input;
  const call = { tool: toolName, filePath, command, cwd };
  return denyReason(
    checkToolCall(KIND_ACCESS[kind], call, { label: `the ${kind} contract`, ...rest }),
  );
}

function text(fields: Record<string, unknown>, key: string): string | undefined {
  const value = fields[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

// A tool call from its name and raw input, as hosts and SDK permission callbacks hand them over.
export function toolCallOf(tool: string, input: unknown, cwd?: string): ToolCall {
  const fields =
    typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  return {
    tool,
    filePath: text(fields, 'file_path') ?? text(fields, 'notebook_path'),
    command: text(fields, 'command'),
    cwd,
    subagentType: text(fields, 'subagent_type'),
  };
}

// Claude Code's versions and platforms differ on the parent of its per-user folder, so each known
// one is accepted.
export function scratchRoots(env: { CLAUDE_CODE_TMPDIR?: string | undefined }): string[] {
  const folder = `claude-${process.getuid?.() ?? 0}`;
  const parents = [
    env.CLAUDE_CODE_TMPDIR,
    process.platform === 'win32' ? undefined : '/tmp',
    tmpdir(),
  ].filter((parent): parent is string => Boolean(parent));
  return [...new Set(parents.map((parent) => join(parent, folder)))];
}

// Cold plugin agents may run without a Carnet row; their type names the kind.
export function kindOfAgentType(agentType: string | undefined): AgentKind | undefined {
  const match = /^rucher[\w-]*:(research|review)$/.exec(agentType ?? '');
  return match?.[1] as AgentKind | undefined;
}
