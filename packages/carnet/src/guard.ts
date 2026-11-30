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
  // A research or analyze agent's throwaway folder, where it may write, install and commit.
  sandbox?: string | null | undefined;
  // Claude Code's per-session temporary folder, where agents write their reports.
  scratchRoot: string;
}

const READ_ONLY_BASH: { pattern: RegExp; label: string }[] = [
  { pattern: /(^|[^\w-])(rm|mv|cp|tee|truncate|chmod|chown|ln)\s/, label: 'file change' },
  { pattern: /\bsed\s+(-\w*\s+)*-i/, label: 'sed -i' },
  {
    pattern:
      /\bgit\s+(?:-[Cc]\s+\S+\s+)*(add|commit|push|stash|reset|checkout|switch|merge|rebase|cherry-pick|apply|restore|rm|mv|tag)\b/,
    label: 'git write',
  },
  {
    pattern:
      /\b(npm|pnpm|yarn|bun)\s+(i|install|add|remove|rm|uninstall|update|up)\b|\bpip3?\s+install\b/,
    label: 'package install',
  },
];

const PUBLISH_BASH = /\bgit\s+(?:-[Cc]\s+\S+\s+)*(commit|push|stash)\b/;
const PUSH_BASH = /\bgit\s+(?:-[Cc]\s+\S+\s+)*push\b/;
const GLOBAL_INSTALL = /\b(npm|pnpm|yarn|bun)\s[^;&|]*(\s-g\b|\s--global\b)/;
const LEADING_CD = /^\s*cd\s+([^\s;&|]+)\s*(?:&&|;)/;
const SHELL_WORDS = /[\s;&|()<>]+/;
// `=>`, `>=` and `->` are operators of an inline script, not redirects.
const REDIRECT = /(?:^|[^<>&\d=-])\d?>>?(?!=)\s*([^\s;&|)]+)/g;
const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*"/g;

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

function writableRedirect(target: string, input: GuardInput): boolean {
  if (target === '/dev/null' || target.startsWith('&')) return true;
  return writable(absolute(target, input.cwd), input);
}

function pathLike(word: string): boolean {
  return word.startsWith('/') || word.startsWith('~') || /(^|\/)\.\.(\/|$)/.test(word);
}

// A writing command passes when it runs in the sandbox and names no path outside it.
function confinedToSandbox(input: GuardInput, sandbox: string): boolean {
  const command = input.command ?? '';
  const lead = LEADING_CD.exec(command);
  const directory = lead ? absolute(lead[1] ?? '', input.cwd) : (input.cwd ?? '/');
  if (!inside(directory, sandbox)) return false;
  return command
    .split(SHELL_WORDS)
    .flatMap((word) => word.replace(/^['"]|['"]$/g, '').split('='))
    .filter(pathLike)
    .every((word) => word === '/dev/null' || writable(absolute(word, directory), input));
}

function readOnlyBashViolation(input: GuardInput): string | undefined {
  const command = input.command ?? '';
  for (const rule of READ_ONLY_BASH) if (rule.pattern.test(command)) return rule.label;
  // A `>` inside quotes is text handed to a program, not a redirect of the shell.
  for (const match of command.replace(QUOTED, "''").matchAll(REDIRECT)) {
    if (!writableRedirect(match[1] ?? '', input)) return `redirect to ${match[1]}`;
  }
  return undefined;
}

export function guardToolCall(input: GuardInput): string | undefined {
  const contract = `the ${input.kind} contract`;
  if (input.kind === 'implement') {
    if (input.toolName === 'Bash') {
      return PUBLISH_BASH.test(input.command ?? '')
        ? `${contract} forbids git commit, push and stash: the human commits`
        : undefined;
    }
    if (!input.worktree || !input.filePath) return undefined;
    const path = absolute(input.filePath, input.cwd);
    if (inside(path, input.worktree) || inside(path, input.scratchRoot)) return undefined;
    return `${contract} limits writes to its worktree ${input.worktree}`;
  }
  const sandbox = input.sandbox;
  if (FILE_TOOLS.has(input.toolName)) {
    if (input.filePath && writable(absolute(input.filePath, input.cwd), input)) return undefined;
    return sandbox
      ? `${contract} limits writes to its sandbox ${sandbox} and the scratchpad`
      : `${contract} is read-only: write only the report in the scratchpad`;
  }
  if (input.toolName !== 'Bash') return undefined;
  if (!sandbox) {
    const violation = readOnlyBashViolation(input);
    return violation ? `${contract} is read-only: ${violation} is not allowed` : undefined;
  }
  const command = input.command ?? '';
  if (PUSH_BASH.test(command)) return `${contract} forbids git push`;
  if (GLOBAL_INSTALL.test(command)) return `${contract} forbids global package installs`;
  const violation = readOnlyBashViolation(input);
  if (!violation || confinedToSandbox(input, sandbox)) return undefined;
  return `${contract} limits writing commands to its sandbox ${sandbox}: ${violation} is not allowed here`;
}

// Cold plugin agents may run without a Carnet row; their type names the kind.
export function kindOfAgentType(agentType: string | undefined): AgentKind | undefined {
  const match = /^rucher[\w-]*:(research|review)$/.exec(agentType ?? '');
  return match?.[1] as AgentKind | undefined;
}
