import { claudeCodeDialect } from '../../harness-claude-code/src/index.ts';
import { builtInAccess, checkToolCall, denyReason } from '../src/guard.ts';
import type { HarnessToolPayload } from '../src/harnesses/registry.ts';
import { type Carnet, mainLaunchVerdict } from '../src/index.ts';

export interface GuardInput {
  kind: string;
  toolName: string;
  filePath?: string | undefined;
  command?: string | undefined;
  cwd?: string | undefined;
  isolatedSpace?: string | null | undefined;
  sandbox?: string | null | undefined;
  scratchRoots: string[];
  unpaired?: boolean | undefined;
}

export function guardToolCall(input: GuardInput): string | undefined {
  const { kind, toolName, filePath, command, cwd, ...rest } = input;
  const call = claudeCodeDialect.toolCall(toolName, { file_path: filePath, command }, cwd);
  return denyReason(
    checkToolCall(builtInAccess(kind)!, call, { label: `the ${kind} contract`, ...rest }),
  );
}

export function guardMainLaunch(carnet: Carnet, payload: HarnessToolPayload): string | undefined {
  return denyReason(mainLaunchVerdict(carnet, payload));
}

type HookFields = Omit<HarnessToolPayload, 'call' | 'tool_name'> & {
  tool_name: string;
  file_path?: string | undefined;
  command?: string | undefined;
  subagent_type?: string | undefined;
};

// A payload as the Claude Code hooks parse it.
export function toolPayload({
  file_path,
  command,
  subagent_type,
  ...payload
}: HookFields): HarnessToolPayload {
  const input = { file_path, command, subagent_type };
  return { ...payload, call: claudeCodeDialect.toolCall(payload.tool_name, input, payload.cwd) };
}
