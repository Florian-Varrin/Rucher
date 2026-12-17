import { registerInterface } from '@rucher/core';
import { claudeCode } from '@rucher/harness-claude-code';

export function registerHarnesses(): void {
  registerInterface(claudeCode);
}
