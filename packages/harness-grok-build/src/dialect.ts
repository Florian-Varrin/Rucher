import { join } from 'node:path';
import type { HarnessDialect, ToolAction, ToolCall } from '@rucher/protocol';
import { tmpdir } from '@rucher/system';

// The names Grok gives its tools in a hook.
const ACTIONS: Readonly<Record<string, ToolAction>> = {
  Write: 'write-file',
  StrReplace: 'write-file',
  EditNotebook: 'write-file',
  Delete: 'write-file',
  // Only with a download_path.
  FetchMcpResource: 'write-file',
  Shell: 'shell',
  Task: 'spawn-agent',
  AskQuestion: 'question',
};

const PATH_FIELDS = ['file_path', 'path', 'target_file', 'target_notebook', 'download_path'];

function text(fields: Record<string, unknown>, key: string): string | undefined {
  const value = fields[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function toolCall(tool: string, input: unknown, cwd?: string): ToolCall {
  const fields =
    typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  const given = PATH_FIELDS.map((key) => text(fields, key)).find(Boolean);
  const from = text(fields, 'cwd') ?? cwd;
  const search = tool === 'Grep' || tool === 'SemanticSearch';
  let action = Object.hasOwn(ACTIONS, tool) ? ACTIONS[tool]! : 'other';
  if (tool === 'FetchMcpResource' && !given) action = 'other';
  return {
    action,
    filePath: given ?? (search ? from : undefined),
    command: text(fields, 'command'),
    cwd: from,
    ...(search ? { search: true } : {}),
  };
}

function temporaryRoots(env: Record<string, string | undefined>): string[] {
  const folder = `rucher-grok-${process.getuid?.() ?? 0}`;
  const parents = [
    process.platform === 'win32' ? undefined : '/tmp',
    env.TMPDIR ?? tmpdir(),
  ].filter((parent): parent is string => Boolean(parent));
  return [...new Set(parents.map((parent) => join(parent, folder)))];
}

export const grokBuildDialect: HarnessDialect = {
  id: 'grok-build',
  displayName: 'Grok Build',
  toolCall,
  temporaryRoots,
  nativeInstructionFiles: ['AGENTS.md', 'CLAUDE.md'],
  // No file of the run directory brings it the workspace's notes and per-repo instructions.
  appendsRepoContext: true,
  hookContextLimit: 10_000,
};
