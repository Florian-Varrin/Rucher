import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { grokBuildDialect } from '../../harness-grok-build/src/dialect.ts';
import {
  createWorkspace,
  openWorkspaceCarnet,
  prepareServerNew,
  registerHarness,
} from '../src/index.ts';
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

registerHarness(grokBuildDialect);

test('a server main gets the notes of its harness once', () => {
  const env = testHome();
  const workspace = createWorkspace('shop', { env, repos: [tempDirectory('shop-api-')] });
  mkdirSync(join(workspace.definition, 'harnesses'));
  writeFileSync(join(workspace.definition, 'harnesses', 'grok-build.md'), 'Carts, on Grok\n');
  writeFileSync(join(workspace.definition, 'harnesses', 'claude-code.md'), 'Carts, on Claude\n');
  const carnet = openWorkspaceCarnet(workspace, { env });
  const start = (name: string, harness: string) =>
    prepareServerNew(carnet, { kind: 'active', name, harness, env });
  const grok = start('cart', 'grok-build');
  expect(grok.systemAppend.match(/Carts, on Grok/g)).toHaveLength(1);
  expect(grok.systemAppend).not.toContain('Carts, on Claude');
  const claude = start('cache', 'claude-code');
  expect(claude.systemAppend).not.toContain('Carts, on');
  expect(readFileSync(join(claude.cwd, 'CLAUDE.md'), 'utf8')).toContain(
    '@harnesses/claude-code.md',
  );
  carnet.close();
});
