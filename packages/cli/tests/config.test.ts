import { globalConfigPath } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createWorkspace } from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import { configCheck, configPath, configShow } from '../src/commands/config.ts';
import { makeIo, tempDirectory } from './helpers.ts';

function setup() {
  const env = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_CONFIG_DIR: tempDirectory('claude-') };
  const workspace = createWorkspace('shop', { env });
  const file = join(workspace.definition, 'workspace.json');
  const writeWorkspace = (extra: Record<string, unknown>) =>
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...extra }));
  const writeGlobal = (config: unknown) => {
    mkdirSync(dirname(globalConfigPath(rucherPaths(env).config)), { recursive: true });
    writeFileSync(globalConfigPath(rucherPaths(env).config), JSON.stringify(config));
  };
  return { env, writeWorkspace, writeGlobal };
}

test('config check warns about an obsolete permission key without failing', () => {
  const { env, writeWorkspace } = setup();
  writeWorkspace({ autonomy: { gestures: { permission: 'human' } } });
  const io = makeIo({ env });
  expect(configCheck(io)).toBe(0);
  expect(io.errors.join('')).toContain('is obsolete');
});

test('config check warns about an old compactAbove percent without failing', () => {
  const { env, writeGlobal } = setup();
  writeGlobal({ context: { compactAbove: 80 } });
  const profiles = join(rucherPaths(env).config, 'profiles');
  mkdirSync(profiles, { recursive: true });
  const profile = join(profiles, 'wide.md');
  writeFileSync(profile, '---\nname: wide\nextends: off\ncontext:\n  compactAbove: 80\n---\n');
  const io = makeIo({ env });
  expect(configCheck(io)).toBe(0);
  const warnings = io.errors.join('');
  expect(warnings).toContain(
    `${globalConfigPath(rucherPaths(env).config)}: context.compactAbove 80 was a percent`,
  );
  expect(warnings).toContain(`${profile}: context.compactAbove 80 was a percent`);
});

test('config path prints the global file in the config folder', () => {
  const io = makeIo();
  expect(configPath(io)).toBe(0);
  expect(io.output.join('')).toBe(`${io.env.RUCHER_HOME}/config/config.json\n`);
});

test('config show --sources tells which level and source set each key and each run pair', () => {
  const { env, writeWorkspace, writeGlobal } = setup();
  writeGlobal({ run: { review: 'claude-code/opus' } });
  writeWorkspace({ autonomy: 'assist' });
  const io = makeIo({ env });
  expect(configShow(io, { workspace: 'shop', sources: true })).toBe(0);
  const output = io.output.join('');
  expect(output).toContain('config of workspace shop');
  expect(output).toContain('autonomy.profile = assist  workspace · key');
  expect(output).toContain('waves.launch = confirm  workspace · profile assist');
  expect(output).toContain('autonomy.permissions = default  workspace · profile assist');
  expect(output).toContain('context.coldAbove = 180000  default');
  expect(output).toContain('context.compactAbove = 200000  default');
  expect(output).toMatch(/review\s+claude-code\/opus\s+run\.kinds\.review · global · key/);
  expect(output).toMatch(/research\s+claude-code \(its default model\)\s+run\.default · default/);
  expect(output).toMatch(/plan\s+claude-code \(its default model\)\s+run\.default · default/);
  const json = makeIo({ env });
  expect(configShow(json, { workspace: 'shop', kind: 'review', json: true })).toBe(0);
  expect(JSON.parse(json.output.join('')).run).toEqual({
    review: { harness: 'claude-code', model: 'opus', key: 'run.kinds.review' },
  });
});

test('config show prints a model-only run key with the harness from the level below', () => {
  const { env, writeWorkspace } = setup();
  writeWorkspace({ run: { review: { model: 'haiku' } } });
  const io = makeIo({ env });
  expect(configShow(io, { workspace: 'shop', sources: true })).toBe(0);
  const output = io.output.join('');
  expect(output).toContain(
    'run.kinds.review = haiku (harness from the level below)  workspace · key',
  );
  expect(output).not.toContain('undefined');
  expect(output).toMatch(/review\s+claude-code\/haiku\s+run\.kinds\.review · workspace · key/);
});

test('config show flags a pair the claude-code interface cannot run', () => {
  const { env, writeWorkspace } = setup();
  writeWorkspace({ run: { review: 'grok-build/grok-4.7' } });
  const io = makeIo({ env });
  expect(configShow(io, { workspace: 'shop', kind: 'review' })).toBe(0);
  expect(io.output.join('')).toContain('grok-build/grok-4.7');
  expect(io.output.join('')).toContain('not in claude-code');
});

test('config show and check report an ignored workspace config instead of failing', () => {
  const { env, writeWorkspace } = setup();
  writeWorkspace({ atonomy: 'auto' });
  const shown = makeIo({ env });
  expect(configShow(shown, { workspace: 'shop' })).toBe(0);
  expect(shown.output.join('')).toContain('config of workspace shop');
  expect(shown.errors.join('')).toContain('warning: workspace config ignored:');
  const json = makeIo({ env });
  expect(configShow(json, { workspace: 'shop', json: true })).toBe(1);
  expect(JSON.parse(json.output.join('')).problems[0]).toContain('atonomy');
  const checked = makeIo({ env });
  expect(configCheck(checked)).toBe(1);
  expect(checked.errors.join('')).toContain('atonomy');
});

test('config check reports invalid files, unsafe autonomy and unknown kinds', () => {
  const { env, writeWorkspace, writeGlobal } = setup();
  const ok = makeIo({ env });
  expect(configCheck(ok)).toBe(0);
  expect(ok.output.join('')).toContain('config ok');
  writeGlobal({ run: { reveiw: 'claude-code/opus' } });
  writeWorkspace({ autonomy: { gestures: { push: 'auto' } } });
  const io = makeIo({ env });
  expect(configCheck(io)).toBe(1);
  const errors = io.errors.join('');
  expect(errors).toContain('warning: ');
  expect(errors).toContain('run.reveiw names no known kind');
  expect(errors).toContain(
    'error: workspace shop: autonomy.gestures.push: auto needs deliver target task or own',
  );
  writeWorkspace({ waves: { launch: 'soon' } });
  const invalid = makeIo({ env });
  expect(configCheck(invalid, { workspace: 'shop' })).toBe(1);
  expect(invalid.errors.join('')).toContain('waves.launch');
});

test('config check refuses apply.target and a pr on main, and names deliver per kind', () => {
  const { env, writeWorkspace, writeGlobal } = setup();
  writeGlobal({ apply: { target: 'branch' } });
  const replaced = makeIo({ env });
  expect(configCheck(replaced)).toBe(1);
  expect(replaced.errors.join('')).toContain(
    'apply.target was replaced by deliver: { level, target }',
  );
  writeGlobal({ deliver: { kinds: { implment: 'isolated' } } });
  writeWorkspace({ deliver: 'pr' });
  const io = makeIo({ env });
  expect(configCheck(io)).toBe(1);
  const errors = io.errors.join('');
  expect(errors).toContain('deliver.kinds.implment names no known kind');
  expect(errors).toContain('workspace shop: deliver: level pr needs target task or own');
  const shown = makeIo({ env });
  configShow(shown, { workspace: 'shop' });
  expect(shown.output.join('')).toContain('deliver = pr on main');
});
