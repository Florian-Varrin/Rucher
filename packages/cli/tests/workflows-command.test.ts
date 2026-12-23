import { definitionDirectories, WORKFLOWS_DIRECTORY } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWorkspace } from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import { configCheck } from '../src/commands/config.ts';
import { workflowsCheck, workflowsList, workflowsShow } from '../src/commands/workflows.ts';
import { makeIo, tempDirectory } from './helpers.ts';

function setup() {
  const env = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_CONFIG_DIR: tempDirectory('claude-') };
  const workspace = createWorkspace('shop', { env });
  const [user, own] = definitionDirectories(
    WORKFLOWS_DIRECTORY,
    rucherPaths(env).config,
    workspace,
  );
  const write = (where: 'user' | 'workspace', name: string, text: string) => {
    const directory = (where === 'user' ? user : own)!.path;
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${name}.md`), text);
  };
  return { env, write };
}

const QUICK =
  '---\nname: quick\nextends: plan-implement\nsteps:\n  - kind: plan\n  - kind: implement\n    via: promote\n---\n';
const OPUS = QUICK.replace('via: promote', 'via: promote\n    run: claude-code/opus');

test('workflows list shows the built-ins and the layers, show gives each step its transition', () => {
  const { env, write } = setup();
  write('workspace', 'quick', QUICK);
  const io = makeIo({ env });
  expect(workflowsList(io, { workspace: 'shop' })).toBe(0);
  const output = io.output.join('');
  expect(output).toMatch(/feature\s+built-in\s+plan → implement → review/);
  expect(output).toMatch(/quick\s+workspace\s+plan → implement extends plan-implement/);
  const show = makeIo({ env });
  expect(workflowsShow(show, 'feature')).toBe(0);
  const text = show.output.join('');
  expect(text).toContain('1. plan → promote implement');
  expect(text).toContain(
    '3. review via spawn loop resume source × 3, exhausted promote implement → inject',
  );
  const missing = makeIo({ env });
  expect(workflowsShow(missing, 'nope')).toBe(1);
  expect(missing.errors.join('')).toContain('no workflow named nope');
});

test('workflows check and config check report an invalid workflow', () => {
  const { env, write } = setup();
  expect(workflowsCheck(makeIo({ env }))).toBe(0);
  write('user', 'quick', OPUS);
  const io = makeIo({ env });
  expect(workflowsCheck(io)).toBe(1);
  expect(io.errors.join('')).toContain("via promote keeps the agent's harness and model");
  const config = makeIo({ env });
  expect(configCheck(config)).toBe(1);
  expect(config.errors.join('')).toContain('quick.md');
});
