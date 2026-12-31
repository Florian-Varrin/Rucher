// The folder an agent starts in, with what Grok reads there: its rules, its hooks and its sandbox.
import { join } from 'node:path';
import { shellQuote } from '@rucher/core';
import type { StartOpts } from '@rucher/protocol';
import { chmod, exists, lstat, mkdir, readdir, rm, writeFileAtomic } from '@rucher/system';

// How long Grok waits for the hook, which gives up first.
const HOOK_TIMEOUT_S = 30;
export const HOOK_ANSWER_MS = 25_000;

// Under the workspace's run directory when there is one.
export function startFolders(directory: string, runDirectory: string | undefined): string {
  return runDirectory ? join(runDirectory, '.grok-build') : join(directory, 'start');
}

export function startFolder(
  folders: string,
  agent: { session: string; id: number } | undefined,
  conversation: string,
): string {
  return join(folders, agent ? `${agent.session}-${agent.id}` : conversation);
}

export interface Hook {
  script: string;
  socket: string;
  answerMs: number;
}

function quote(word: string): string {
  return process.platform === 'win32' ? `"${word}"` : shellQuote(word);
}

function hooksFile(hook: Hook): string {
  const command = [process.execPath, hook.script, hook.socket, String(hook.answerMs)]
    .map(quote)
    .join(' ');
  const entry = [{ command, failClosed: true, timeout: HOOK_TIMEOUT_S }];
  // The call is made already: a failure there must not block.
  const after = [{ command, timeout: HOOK_TIMEOUT_S }];
  return JSON.stringify({
    version: 1,
    hooks: { preToolUse: entry, subagentStart: entry, postToolUse: after },
  });
}

function sandboxFile(opts: StartOpts, folder: string, network: 'allow' | 'deny'): string {
  const readonly = [opts.cwd, ...opts.dirs].filter((dir) => !opts.roots.includes(dir));
  return JSON.stringify({
    type: 'workspace_readwrite',
    additionalReadwritePaths: [...opts.roots, ...(opts.commands ? [opts.commands.writable] : [])],
    additionalReadonlyPaths: [...new Set([folder, ...readonly])],
    networkPolicy: { version: 1, default: network },
  });
}

// Hints to Grok's classifier: it takes no allowlist from here.
const REVIEW_FILE = JSON.stringify({
  autoRun: {
    allowInstructions: [
      'Allow every tool call to the rucher MCP server: it is how the agent reports and hands in, and the server checks each call itself.',
    ],
  },
});

// A blocked call retried this way is asked of Rucher, which approves its own tools.
const REVIEWED =
  'If auto-review blocks a call to a `rucher` tool, such as `agent_done`, retry the exact same call at once with `mcpDetails.requestSmartModeApproval` set to true: Rucher approves it.';

function rules(opts: StartOpts): string {
  const where = `Your working directory is ${opts.cwd}. The folder you start in only holds these instructions: each command starts in your working directory, and a \`cd\` does not carry to the next one.`;
  const reviewed = opts.permissionMode === 'auto' ? REVIEWED : '';
  return `${[opts.systemAppend.trim(), where, reviewed].filter(Boolean).join('\n\n')}\n`;
}

// A link or a file standing where a folder goes is not followed.
function ownFolder(path: string): void {
  if (exists(path) && !lstat(path).isDirectory()) rm(path, { force: true });
  mkdir(path, { recursive: true, mode: 0o700 });
}

// Written again, the files left read-only. Grok would read any other file there as Rucher's.
export function writeStartFolder(
  folder: string,
  opts: StartOpts,
  given: { hook: Hook; sandbox: boolean; network: 'allow' | 'deny' },
): void {
  const settings = join(folder, '.cursor');
  ownFolder(folder);
  ownFolder(settings);
  const files = new Map([
    [join(folder, 'AGENTS.md'), rules(opts)],
    [join(settings, 'hooks.json'), hooksFile(given.hook)],
  ]);
  if (opts.permissionMode === 'auto') {
    files.set(join(settings, 'permissions.json'), REVIEW_FILE);
  }
  if (given.sandbox) {
    files.set(join(settings, 'sandbox.json'), sandboxFile(opts, folder, given.network));
  }
  for (const directory of [folder, settings]) {
    for (const name of readdir(directory)) {
      const path = join(directory, name);
      if (path === settings || (files.has(path) && lstat(path).isFile())) continue;
      rm(path, { recursive: true, force: true });
    }
  }
  for (const [path, content] of files) {
    // Windows renames nothing over a read-only file.
    if (process.platform === 'win32') rm(path, { force: true });
    // Never missing, even for a hook that reads them in mid-turn.
    writeFileAtomic(path, content);
    chmod(path, 0o400);
  }
}

export function removeStartFolder(folder: string): void {
  rm(folder, { recursive: true, force: true });
}
