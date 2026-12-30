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
  const call = { tool: toolName, filePath, command, cwd };
  return denyReason(
    checkToolCall(builtInAccess(kind)!, call, { label: `the ${kind} contract`, ...rest }),
  );
}

export function guardMainLaunch(carnet: Carnet, payload: HarnessToolPayload): string | undefined {
  return denyReason(mainLaunchVerdict(carnet, payload));
}
