import type { RucherInjection } from '@rucher/core';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// dist/cli.mjs once built, src/injection.ts in development: both sit one folder under the package.
const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// The repo's plugin wins in development, so a build's copy never hides an edit.
export function pluginDirectory(root = PACKAGE_ROOT): string {
  const source = join(root, '..', '..', 'plugins', 'claude-code');
  if (existsSync(join(source, '.claude-plugin', 'plugin.json'))) return source;
  return join(root, 'plugin');
}

export function rucherInjection(root = PACKAGE_ROOT): RucherInjection {
  return {
    command: process.execPath,
    args: [join(root, 'dist', 'cli.mjs')],
    pluginDirectory: pluginDirectory(root),
  };
}
