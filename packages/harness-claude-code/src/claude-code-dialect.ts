import { join } from 'node:path';
import type { HarnessDialect, ToolAction, ToolCall } from '@rucher/protocol';
import { tmpdir } from '@rucher/system';

const ACTIONS: Readonly<Record<string, ToolAction>> = {
  Edit: 'write-file',
  MultiEdit: 'write-file',
  Write: 'write-file',
  NotebookEdit: 'write-file',
  Bash: 'shell',
  Agent: 'spawn-agent',
  Task: 'spawn-agent',
  EnterPlanMode: 'enter-plan',
  AskUserQuestion: 'question',
};

function text(fields: Record<string, unknown>, key: string): string | undefined {
  const value = fields[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function toolCall(tool: string, input: unknown, cwd?: string): ToolCall {
  const fields =
    typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  const agentType = text(fields, 'subagent_type');
  const search = tool === 'Grep';
  return {
    action: Object.hasOwn(ACTIONS, tool) ? ACTIONS[tool]! : 'other',
    filePath:
      text(fields, 'file_path') ??
      text(fields, 'notebook_path') ??
      (search ? (text(fields, 'path') ?? cwd) : undefined),
    command: text(fields, 'command'),
    cwd,
    agentType,
    fork: agentType === 'fork',
    builtInPlan: agentType === 'Plan',
    ...(search ? { search: true } : {}),
  };
}

// Claude Code's versions and platforms differ on the parent of its per-user folder, so each known
// one is accepted.
function temporaryRoots(env: Record<string, string | undefined>): string[] {
  const folder = `claude-${process.getuid?.() ?? 0}`;
  const parents = [
    env.CLAUDE_CODE_TMPDIR,
    process.platform === 'win32' ? undefined : '/tmp',
    tmpdir(),
  ].filter((parent): parent is string => Boolean(parent));
  return [...new Set(parents.map((parent) => join(parent, folder)))];
}

export const claudeCodeDialect: HarnessDialect = {
  id: 'claude-code',
  displayName: 'Claude Code',
  toolCall,
  temporaryRoots,
  // Loaded from added directories too, given CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD.
  nativeInstructionFiles: ['CLAUDE.md', join('.claude', 'CLAUDE.md')],
  // Past it the model gets a preview and a file path.
  hookContextLimit: 10_000,
  questionTool: 'AskUserQuestion',
  launcher: {
    tool: 'Agent',
    typeParameter: 'subagent_type',
    forkType: 'fork',
    coldType: (kind) => `rucher:${kind}`,
    kindOfType: (agentType) => /^rucher[\w-]*:([a-z0-9-]+)$/.exec(agentType)?.[1],
  },
  modelPrefix: 'claude-',
};
