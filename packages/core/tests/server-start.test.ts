import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { createWorkspace, openWorkspaceCarnet, prepareServerNew } from '../src/index.ts';
import { tempDirectory, testHome } from './helpers.ts';

test('a server main gets the workspace instructions once, through the rendered CLAUDE.md', () => {
  const env = testHome();
  const workspace = createWorkspace('shop', { env, repos: [tempDirectory('shop-api-')] });
  writeFileSync(join(workspace.definition, 'AGENTS.md'), 'Carts expire after a day\n');
  const carnet = openWorkspaceCarnet(workspace, { env });
  const start = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cache',
    harness: 'claude-code',
    env,
  });
  expect(start.systemAppend).not.toContain('Carts expire after a day');
  expect(readFileSync(join(start.cwd, 'CLAUDE.md'), 'utf8')).toContain('@AGENTS.md');
  expect(readFileSync(join(start.cwd, 'AGENTS.md'), 'utf8')).toContain('Carts expire after a day');
  carnet.close();
});
