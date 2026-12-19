import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vite-plus/test';
import { SHIPPED_PLUGIN } from '../scripts/copy-plugin.ts';
import { GENERATED_DIRECTORY, PLUGIN_DIRECTORY } from '../scripts/kinds.ts';
import { CORE_RULES_PATH } from '../scripts/prompt-core.ts';
import { SKILL_PATH } from '../scripts/skill.ts';

// Rule 7: the build generates definitions into config and the plugin, never into Carnet.
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const ALLOWED = ['packages/config/src/generated', 'plugins/', 'packages/cli/plugin'];
const MARKER = /^(\/\/|<!--) Generated from \S+ by pnpm run build\. Do not edit\./m;
const SKIPPED = new Set(['node_modules', 'dist', '.turbo', 'coverage', '.vite', 'target']);

const allowed = (path: string) => ALLOWED.some((prefix) => path.startsWith(prefix));

function generatedFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      // A copy of plugins/, rebuilt by the build.
      if (SKIPPED.has(entry.name) || relative(ROOT, path) === 'packages/cli/plugin') continue;
      found.push(...generatedFiles(path));
    } else if (entry.isFile() && MARKER.test(readFileSync(path, 'utf8'))) {
      found.push(relative(ROOT, path));
    }
  }
  return found;
}

test('the build writes only to config generated files and the plugin', () => {
  for (const target of [
    GENERATED_DIRECTORY,
    PLUGIN_DIRECTORY,
    CORE_RULES_PATH,
    SKILL_PATH,
    SHIPPED_PLUGIN,
  ]) {
    expect(allowed(relative(ROOT, target)), target).toBe(true);
  }
});

test('no generated file sits outside config generated files and the plugin', () => {
  const files = [
    ...generatedFiles(join(ROOT, 'packages')),
    ...generatedFiles(join(ROOT, 'plugins')),
  ];
  expect(files.length).toBeGreaterThan(0);
  expect(files.filter((file) => !allowed(file) || file.startsWith('packages/carnet/'))).toEqual([]);
});
