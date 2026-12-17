import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { pluginDirectory, rucherInjection } from '../src/injection.ts';

test('in the repo the launcher injects the source plugin and this CLI', () => {
  const injection = rucherInjection();
  expect(existsSync(join(injection.pluginDirectory, '.claude-plugin', 'plugin.json'))).toBe(true);
  expect(injection.pluginDirectory).toMatch(/plugins\/claude-code$/);
  expect(injection.command).toBe(process.execPath);
  expect(injection.args[0]).toMatch(/packages\/cli\/dist\/cli\.mjs$/);
});

test('an installed CLI uses the plugin it ships', () => {
  const root = join(mkdtempSync(join(tmpdir(), 'cli-')), 'node_modules', '@rucher', 'cli');
  mkdirSync(join(root, 'plugin'), { recursive: true });
  expect(pluginDirectory(root)).toBe(join(root, 'plugin'));
});
