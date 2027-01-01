import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Agent } from '@rucher/carnet';
import { builtInKind, keysPath } from '@rucher/config';
import type { NativeLauncher, ToolCall } from '@rucher/protocol';
import { harnessDialect, writePlacesText } from '@rucher/render';
import { homedir, realPathStrict, rucherPaths } from '@rucher/system';
import { launchVerdict } from './launch.ts';
import { type GitCall, gitCalls, RUN_UNREAD, shellWrites, withoutRun } from './shell.ts';

// read-only writes only its scratchpad and sandbox, isolated only its isolated space, and main is the
// human's own session, where only launches are checked.
export type Access = 'read-only' | 'isolated' | 'main';

export type { ToolCall } from '@rucher/protocol';

export interface CallContext {
  // Names the broken rule in deny reasons, like "the plan contract".
  label: string;
  isolatedSpace?: string | null | undefined;
  // A read-only agent's throwaway folder, where it may write, install and commit.
  sandbox?: string | null | undefined;
  // The agent's notes file, to name in a deny reason; being writable comes from scratchRoots.
  notes?: string | undefined;
  // A read-only agent's report and its own temporary folder, to name in a deny reason too.
  report?: string | undefined;
  temporary?: string | undefined;
  // The harness's temporary folders, where agents write their reports.
  scratchRoots: string[];
  // A cold implement has no Carnet row. A paired implement with no isolated space works in the main repo.
  unpaired?: boolean | undefined;
  launch?:
    | { launcher: NativeLauncher; named?: Agent | undefined; pendingPlan?: Agent | undefined }
    | undefined;
  // The folders a server-run session may write in, whatever its access.
  roots?: string[] | undefined;
  // Where keys.json lives; process.env when absent.
  env?: NodeJS.ProcessEnv | undefined;
}

export type DenyRule =
  | 'write-read-only'
  | 'write-outside-sandbox'
  | 'write-outside-isolated-space'
  | 'write-outside-roots'
  | 'write-other-agent'
  | 'git-publish'
  | 'git-push'
  | 'git-outside-sandbox'
  | 'plan-mode'
  | 'built-in-plan'
  | 'launch-type'
  | 'outside-copy'
  | 'run-unread'
  | 'heavy-command'
  | 'unknown-harness'
  | 'keys-file';

export const UNKNOWN_HARNESS_DENIED =
  'This Rucher cannot read the tool calls of this harness, so none is let through.';

export type Verdict = { allow: true } | { allow: false; rule: DenyRule; reason: string };

export const ALLOW: Verdict = { allow: true };

export function deny(rule: DenyRule, reason: string): Verdict {
  return { allow: false, rule, reason };
}

export function denyReason(verdict: Verdict): string | undefined {
  return verdict.allow ? undefined : verdict.reason;
}

const PUBLISHING = new Set(['commit', 'push', 'stash']);
// stash list and show only read.
const READ_ONLY_STASH = new Set(['list', 'show']);

// The real path of the longest existing prefix, since a file about to be written doesn't exist yet
// and /tmp is a symlink on macOS.
export function realish(path: string): string {
  const full = resolve(path);
  const parent = dirname(full);
  try {
    return realPathStrict(full);
  } catch {
    return parent === full ? full : join(realish(parent), basename(full));
  }
}

export function inside(path: string, folder: string): boolean {
  return realInside(realish(path), folder);
}

/** `inside` for a path already resolved, to check it against many folders. */
export function realInside(real: string, folder: string): boolean {
  const rest = relative(realish(folder), real);
  return rest === '' || (!rest.startsWith('..') && !isAbsolute(rest));
}

export function absolute(path: string, cwd: string | undefined): string {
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
  if (access === 'isolated') {
    if (!ctx.isolatedSpace) {
      if (ctx.unpaired && call.filePath && !inScratch(absolute(call.filePath, call.cwd), ctx)) {
        return deny(
          'write-read-only',
          `${ctx.label} is read-only: write only the report in the scratchpad`,
        );
      }
      return ALLOW;
    }
    if (!call.filePath) return ALLOW;
    const path = absolute(call.filePath, call.cwd);
    if (inside(path, ctx.isolatedSpace) || inScratch(path, ctx)) return ALLOW;
    return deny(
      'write-outside-isolated-space',
      `${ctx.label} limits writes to its isolated space ${ctx.isolatedSpace}`,
    );
  }
  if (call.filePath && writable(absolute(call.filePath, call.cwd), ctx)) return ALLOW;
  const places = writePlacesText(ctx);
  return ctx.sandbox
    ? deny('write-outside-sandbox', `${ctx.label} limits writes to ${places}`)
    : deny('write-read-only', `${ctx.label} is read-only: write only to ${places}`);
}

// Only exact checks: file paths and git publishing. Other shell writes are left to the contract,
// since no pattern catches them all.
function bashVerdict(access: Access, call: ToolCall, ctx: CallContext): Verdict {
  const calls = gitCalls(call.command ?? '', call.cwd).filter(publishing);
  if (calls.length === 0) return ALLOW;
  const sandbox = ctx.sandbox;
  if (!sandbox || access === 'isolated') {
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

function insideRoots(path: string, ctx: CallContext, roots: string[]): boolean {
  return roots.some((root) => inside(path, root)) || writable(path, ctx) || inside(path, '/dev');
}

function rootsVerdict(access: Access, call: ToolCall, ctx: CallContext): Verdict {
  const roots = ctx.roots;
  if (!roots) return ALLOW;
  const places =
    access === 'read-only' ? writePlacesText(ctx) : `the workspace: ${roots.join(', ')}`;
  const fence = `${ctx.label} limits writes to ${places}`;
  if (call.action === 'write-file' && call.filePath) {
    const path = absolute(call.filePath, call.cwd);
    return insideRoots(path, ctx, roots) ? ALLOW : deny('write-outside-roots', fence);
  }
  if (call.action !== 'shell' || !call.command) return ALLOW;
  for (const write of shellWrites(call.command, call.cwd)) {
    if (write.path === undefined) {
      return deny(
        'write-outside-roots',
        `${fence}; a redirect or tee target that can't be known before the shell runs is refused, so write to a literal path`,
      );
    }
    if (!insideRoots(write.path, ctx, roots)) return deny('write-outside-roots', fence);
  }
  return ALLOW;
}

export function checkToolCall(access: Access, call: ToolCall, ctx: CallContext): Verdict {
  const verdict = checkAsWritten(access, call, ctx);
  if (!verdict.allow || call.action !== 'shell' || !call.command) return verdict;
  const real = withoutRun(call.command);
  if ('unread' in real) return deny('run-unread', RUN_UNREAD);
  // An adapter may run this text in place of the one written.
  return real.reserved ? checkAsWritten(access, { ...call, command: real.command }, ctx) : verdict;
}

const KEYS_DENIED = 'keys.json holds secrets and cannot be read';

function keysFile(env: NodeJS.ProcessEnv): string {
  return keysPath(rucherPaths(env).config);
}

function sameKeys(path: string, cwd: string | undefined, keys: string, search: boolean): boolean {
  const given = realish(absolute(path, cwd));
  const target = realish(keys);
  return given === target || (search && inside(target, given));
}

/** File tools must not open keys.json, including in the main session. */
export function keysCallVerdict(call: ToolCall, env: NodeJS.ProcessEnv = process.env): Verdict {
  if (call.action === 'shell') return ALLOW;
  const keys = keysFile(env);
  if (call.filePath && sameKeys(call.filePath, call.cwd, keys, call.search === true))
    return deny('keys-file', KEYS_DENIED);
  return ALLOW;
}

function checkAsWritten(access: Access, call: ToolCall, ctx: CallContext): Verdict {
  const keys = keysCallVerdict(call, ctx.env ?? process.env);
  if (!keys.allow) return keys;
  const roots = rootsVerdict(access, call, ctx);
  if (!roots.allow) return roots;
  if (access === 'main') {
    if (!launches(call) || !ctx.launch) return ALLOW;
    return launchVerdict({ call, ...ctx.launch });
  }
  if (call.action === 'write-file') return fileToolVerdict(access, call, ctx);
  if (call.action === 'shell') return bashVerdict(access, call, ctx);
  return ALLOW;
}

export function writesOrRuns({ action }: ToolCall): boolean {
  return action === 'write-file' || action === 'shell';
}

export function launches({ action }: ToolCall): boolean {
  return action === 'spawn-agent' || action === 'enter-plan';
}

export function scratchRoots(env: NodeJS.ProcessEnv, harness?: string | null): string[] {
  return harnessDialect(harness).temporaryRoots(env);
}

// Cold plugin agents may run without a Carnet row; their type names the built-in kind they run.
export function kindOfAgentType(
  agentType: string | undefined,
  harness?: string | null,
): string | undefined {
  const name = agentType && harnessDialect(harness).launcher?.kindOfType(agentType);
  return name && builtInKind(name) ? name : undefined;
}

// Without a row there is no isolated space, so the built-in's default access applies.
export function builtInAccess(kind: string): Access | undefined {
  const access = builtInKind(kind)?.fields.access;
  return access === undefined ? undefined : [access].flat()[0];
}
