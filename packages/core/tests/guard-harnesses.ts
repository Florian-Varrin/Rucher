import { join } from 'node:path';
import type { HarnessDialect, ToolAction } from '@rucher/protocol';
import { claudeCodeDialect } from '../../harness-claude-code/src/index.ts';
import { registerHarness } from '../src/index.ts';

type Input = Record<string, string>;

export interface GuardedHarness {
  dialect: HarnessDialect;
  write(path: string): [string, Input];
  shell(command: string): [string, Input];
  read(path: string): [string, Input];
  spawn(type: 'fork' | 'built-in plan' | 'other'): [string, Input];
  enterPlan: [string, Input];
}

const ACTIONS: Readonly<Record<string, ToolAction>> = {
  save_file: 'write-file',
  run_command: 'shell',
  delegate: 'spawn-agent',
  draft_first: 'enter-plan',
};

// Nothing in common with Claude Code, so a tool name left in the guard shows.
const madeUpDialect: HarnessDialect = {
  id: 'made-up',
  displayName: 'Made Up',
  toolCall: (tool, input, cwd) => {
    const { target, line, role } = (input ?? {}) as Input;
    return {
      action: ACTIONS[tool] ?? 'other',
      filePath: target,
      command: line,
      cwd,
      agentType: role,
      fork: role === 'twin',
      builtInPlan: role === 'planner',
    };
  },
  temporaryRoots: (env) => [join(env.MADE_UP_TMP ?? '/tmp', 'made-up')],
  nativeInstructionFiles: ['MADE_UP.md'],
  hookContextLimit: 1000,
  launcher: {
    tool: 'delegate',
    typeParameter: 'role',
    forkType: 'twin',
    coldType: (kind) => `made-up:${kind}`,
    kindOfType: (agentType) => /^made-up:(.+)$/.exec(agentType)?.[1],
  },
};

registerHarness(madeUpDialect);

export const GUARDED_HARNESSES: GuardedHarness[] = [
  {
    dialect: claudeCodeDialect,
    write: (path) => ['Write', { file_path: path }],
    shell: (command) => ['Bash', { command }],
    read: (path) => ['Read', { file_path: path }],
    spawn: (type) => [
      'Agent',
      { subagent_type: { fork: 'fork', 'built-in plan': 'Plan', other: 'general-purpose' }[type] },
    ],
    enterPlan: ['EnterPlanMode', {}],
  },
  {
    dialect: madeUpDialect,
    write: (path) => ['save_file', { target: path }],
    shell: (command) => ['run_command', { line: command }],
    read: (path) => ['open_file', { target: path }],
    spawn: (type) => [
      'delegate',
      { role: { fork: 'twin', 'built-in plan': 'planner', other: 'helper' }[type] },
    ],
    enterPlan: ['draft_first', {}],
  },
];
