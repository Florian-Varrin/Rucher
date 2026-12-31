import { registerInterface } from '@rucher/core';
import { claudeCode } from '@rucher/harness-claude-code';
import { registerGrokBuild } from '@rucher/harness-grok-build';

export function registerHarnesses(): void {
  registerInterface(claudeCode);
  registerGrokBuild();
}
