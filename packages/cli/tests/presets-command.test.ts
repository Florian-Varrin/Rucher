import { definitionDirectories, PRESETS_DIRECTORY } from '@rucher/config';
import { createWorkspace } from '@rucher/core';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { presetsCheck, presetsList, presetsShow } from '../src/commands/presets.ts';
import { makeIo, tempDirectory } from './helpers.ts';

function setup() {
  const claude = tempDirectory('claude-');
  const env = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_CONFIG_DIR: claude };
  const workspace = createWorkspace('shop', { env });
  const [user, own] = definitionDirectories(PRESETS_DIRECTORY, rucherPaths(env).config, workspace);
  const write = (where: 'user' | 'workspace', name: string, text: string) => {
    const directory = (where === 'user' ? user : own)!.path;
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${name}.md`), text);
  };
  return { env, claude, write };
}

test('presets list shows every layer, and the invalid ones', () => {
  const { env, write } = setup();
  write('workspace', 'quick', '---\nkind: implement\n---\n');
  write('user', 'broken', '---\nextends: nobody\n---\n');
  write('user', 'feature', '---\nkind: nothing\n---\n');
  const io = makeIo({ env });
  expect(presetsList(io, { workspace: 'shop' })).toBe(0);
  const output = io.output.join('');
  expect(output).toMatch(/feature\s+built-in\s+\[plan\].*a definition above is invalid/);
  expect(output).toMatch(/quick\s+workspace\s+\[implement\]/);
  expect(output).toMatch(/broken\s+user.*invalid/);
});

test('presets show says where each value comes from', () => {
  const { env, write } = setup();
  write('user', 'feature', '---\nextends: feature\nrun: { model: opus }\n---\n');
  write('user', 'quick', '---\nkind: implement\n---\n');
  const io = makeIo({ env });
  expect(presetsShow(io, 'feature')).toBe(0);
  const output = io.output.join('');
  expect(output).toContain('kind = plan  feature (built-in)');
  expect(output).toContain('run.model = opus  feature (user)');
  expect(output).toContain('text  feature (built-in)');
  const quick = makeIo({ env });
  expect(presetsShow(quick, 'quick')).toBe(0);
  expect(quick.output.join('')).toContain('mode = fork  kind implement');
  const json = makeIo({ env });
  expect(presetsShow(json, 'feature', { json: true })).toBe(0);
  expect(JSON.parse(json.output.join('')).sources['run.model'].layer).toBe('user');
});

test('presets check reports each problem once, and refuses names Claude Code ships', () => {
  const { env, write } = setup();
  const ok = makeIo({ env });
  expect(presetsCheck(ok)).toBe(0);
  expect(ok.output.join('')).toBe('presets ok\n');
  write('user', 'compact', '---\nkind: plan\n---\n');
  write('user', 'new', '---\nkind: plan\n---\n');
  const io = makeIo({ env });
  expect(presetsCheck(io)).toBe(1);
  const errors = io.errors.join('');
  expect(
    errors.match(/presets\/compact\.md: name: \/compact is already a Claude Code/g),
  ).toHaveLength(1);
  expect(errors).not.toContain('new.md');
});

test('a skill of the same name warns and leaves the preset resolved', () => {
  const { env, claude } = setup();
  const skill = (name: string, frontmatter: string) => {
    mkdirSync(join(claude, 'skills', name), { recursive: true });
    writeFileSync(join(claude, 'skills', name, 'SKILL.md'), `---\n${frontmatter}\n---\n`);
  };
  skill('feature', 'name: feature');
  const show = makeIo({ env });
  expect(presetsShow(show, 'feature')).toBe(0);
  expect(show.errors.join('')).toContain('warning: name: /feature is also the skill');
  const check = makeIo({ env });
  expect(presetsCheck(check)).toBe(0);
  expect(check.errors.join('')).toContain('built-in feature: name: /feature is also the skill');
  skill('feature', 'name: feature\nuser-invocable: false');
  const hidden = makeIo({ env });
  expect(presetsCheck(hidden)).toBe(0);
  expect(hidden.errors).toEqual([]);
});

test('a replaced built-in text is said by list, show and check, each once', () => {
  const { env, write } = setup();
  write('user', 'feature', '---\nextends: feature\n---\nMine.\n');
  const list = makeIo({ env });
  expect(presetsList(list, { workspace: 'shop' })).toBe(0);
  expect(list.output.join('')).toContain('replaces the built-in text');
  expect(list.output.join('')).not.toContain('a command has this name');
  const show = makeIo({ env });
  expect(presetsShow(show, 'feature')).toBe(0);
  expect(show.errors.join('').match(/replaces the built-in text/g)).toHaveLength(1);
  const check = makeIo({ env });
  expect(presetsCheck(check)).toBe(0);
  expect(check.errors.join('').match(/replaces the built-in text/g)).toHaveLength(1);
});
