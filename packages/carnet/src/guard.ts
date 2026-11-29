import { isAbsolute, relative, resolve } from 'node:path';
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
  // Claude Code's per-session temporary folder, where agents write their reports.
  scratchRoot: string;
}

const READ_ONLY_BASH: { pattern: RegExp; label: string }[] = [
  { pattern: /(^|[^\w-])(rm|mv|cp|tee|truncate|chmod|chown|ln)\s/, label: 'file change' },
  { pattern: /\bsed\s+(-\w*\s+)*-i/, label: 'sed -i' },
  {
    pattern:
      /\bgit\s+(add|commit|push|stash|reset|checkout|switch|merge|rebase|cherry-pick|apply|restore|rm|mv|tag)\b/,
    label: 'git write',
  },
  {
    pattern:
      /\b(npm|pnpm|yarn|bun)\s+(i|install|add|remove|rm|uninstall|update|up)\b|\bpip3?\s+install\b/,
    label: 'package install',
  },
];

const PUBLISH_BASH = /\bgit\s+(commit|push|stash)\b/;
// `=>`, `>=` and `->` are operators of an inline script, not redirects.
const REDIRECT = /(?:^|[^<>&\d=-])\d?>>?(?!=)\s*([^\s;&|)]+)/g;
const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*"/g;

function inside(path: string, folder: string): boolean {
  const rest = relative(resolve(folder), resolve(path));
  return rest === '' || (!rest.startsWith('..') && !isAbsolute(rest));
}

function absolute(path: string, cwd: string | undefined): string {
  return isAbsolute(path) ? path : resolve(cwd ?? '/', path);
}

function writableRedirect(target: string, input: GuardInput): boolean {
  if (target === '/dev/null' || target.startsWith('&')) return true;
  return inside(absolute(target, input.cwd), input.scratchRoot);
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
  if (FILE_TOOLS.has(input.toolName)) {
    if (input.filePath && inside(absolute(input.filePath, input.cwd), input.scratchRoot)) {
      return undefined;
    }
    return `${contract} is read-only: write only the report in the scratchpad`;
  }
  if (input.toolName === 'Bash') {
    const violation = readOnlyBashViolation(input);
    return violation ? `${contract} is read-only: ${violation} is not allowed` : undefined;
  }
  return undefined;
}

// Cold plugin agents may run without a Carnet row; their type names the kind.
export function kindOfAgentType(agentType: string | undefined): AgentKind | undefined {
  const match = /^rucher[\w-]*:(research|review)$/.exec(agentType ?? '');
  return match?.[1] as AgentKind | undefined;
}
