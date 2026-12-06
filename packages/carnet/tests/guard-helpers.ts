import type { AgentKind } from '../src/agents.ts';
import { checkToolCall, denyReason, KIND_ACCESS } from '../src/guard.ts';
import type { HostToolPayload } from '../src/hosts/host.ts';
import { type Carnet, mainLaunchVerdict } from '../src/index.ts';

export interface GuardInput {
  kind: AgentKind;
  toolName: string;
  filePath?: string | undefined;
  command?: string | undefined;
  cwd?: string | undefined;
  worktree?: string | null | undefined;
  sandbox?: string | null | undefined;
  scratchRoots: string[];
  unpaired?: boolean | undefined;
}

export function guardToolCall(input: GuardInput): string | undefined {
  const { kind, toolName, filePath, command, cwd, ...rest } = input;
  const call = { tool: toolName, filePath, command, cwd };
  return denyReason(
    checkToolCall(KIND_ACCESS[kind], call, { label: `the ${kind} contract`, ...rest }),
  );
}

export function guardMainLaunch(carnet: Carnet, payload: HostToolPayload): string | undefined {
  return denyReason(mainLaunchVerdict(carnet, payload));
}
