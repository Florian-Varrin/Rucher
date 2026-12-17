import { cpSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
export const PLUGIN_SOURCE = `${repositoryRoot}plugins/claude-code`;
export const SHIPPED_PLUGIN = `${repositoryRoot}packages/cli/plugin`;

// The CLI package carries its plugin, so the two never drift apart.
export function copyPlugin(): void {
  rmSync(SHIPPED_PLUGIN, { recursive: true, force: true });
  cpSync(PLUGIN_SOURCE, SHIPPED_PLUGIN, { recursive: true });
}

if (import.meta.main) copyPlugin();
