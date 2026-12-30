import {
  claudeAutoCompactOff,
  claudeEstimatedCompactAt,
} from '../../harness-claude-code/src/index.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { tempDirectory } from './helpers.ts';

function setup() {
  const config = tempDirectory();
  const project = tempDirectory();
  mkdirSync(join(project, '.claude'));
  const write = (path: string, value: object) => writeFileSync(path, JSON.stringify(value));
  return {
    env: { CLAUDE_CONFIG_DIR: config } as NodeJS.ProcessEnv,
    project,
    user: (value: object) => write(join(config, 'settings.json'), value),
    shared: (value: object) => write(join(project, '.claude', 'settings.json'), value),
    local: (value: object) => write(join(project, '.claude', 'settings.local.json'), value),
  };
}

test('the estimate is the smallest of the model and configured windows, less a reserve', () => {
  const { env, project, user, shared, local } = setup();
  const estimate = (window = 1_000_000, variable?: string) =>
    claudeEstimatedCompactAt(
      window,
      { ...env, CLAUDE_CODE_AUTO_COMPACT_WINDOW: variable },
      project,
    );
  expect(estimate()).toBe(367_000);
  expect(estimate(200_000)).toBe(167_000);
  user({ autoCompactWindow: 500_000 });
  expect(estimate()).toBe(467_000);
  shared({ autoCompactWindow: 300_000 });
  expect(estimate()).toBe(267_000);
  local({ autoCompactWindow: 200_000 });
  expect(estimate()).toBe(167_000);
  expect(estimate(1_000_000, '600000')).toBe(567_000);
  expect(estimate(1_000_000, '1M')).toBe(967_000);
  expect(estimate(1_000_000, '200')).toBe(67_000);
  expect(estimate(1_000_000, 'all')).toBe(167_000);
});

test('auto-compaction is off by either variable, or by the highest setting that says', () => {
  const { env, project, user, local } = setup();
  const off = (extra: NodeJS.ProcessEnv = {}) =>
    claudeAutoCompactOff({ ...env, ...extra }, project);
  expect(off()).toBe(false);
  expect(off({ DISABLE_AUTO_COMPACT: '1' })).toBe(true);
  expect(off({ DISABLE_COMPACT: 'true' })).toBe(true);
  expect(off({ DISABLE_COMPACT: '0' })).toBe(false);
  user({ autoCompactEnabled: false });
  expect(off()).toBe(true);
  local({ autoCompactEnabled: true });
  expect(off()).toBe(false);
});

test('the window saved for a model is used for that model, unless the variable is set', () => {
  const { env, project, user, local } = setup();
  const saved = (autoCompactWindow: unknown) => ({ autoCompactWindow });
  const estimate = (model?: string, variable?: string) =>
    claudeEstimatedCompactAt(
      1_000_000,
      { ...env, CLAUDE_CODE_AUTO_COMPACT_WINDOW: variable },
      project,
      model,
    );
  user({ modelSettings: { 'claude-opus-5-5': saved(1_000_000) } });
  for (const id of [
    'claude-opus-5-5',
    'claude-opus-5-5[1m]',
    'claude-opus-5-5-20260101',
    'us.anthropic.claude-opus-5-5-20260101-v1:0',
    'claude-opus-5-5@20260101',
  ]) {
    expect(estimate(id)).toBe(967_000);
  }
  for (const id of ['claude-opus-5', 'claude-haiku-5-5', 'my-gateway-model', undefined]) {
    expect(estimate(id)).toBe(367_000);
  }
  user({ autoCompactWindow: 500_000, modelSettings: { 'claude-opus-5-5': saved(600_000) } });
  expect(estimate('claude-opus-5-5')).toBe(567_000);
  expect(estimate('claude-haiku-5-5')).toBe(467_000);
  expect(estimate('claude-opus-5-5', '200k')).toBe(167_000);
  local({ autoCompactWindow: 200_000 });
  expect(estimate('claude-opus-5-5')).toBe(167_000);
  local({ modelSettings: { 'claude-opus-5-5': saved('auto') } });
  expect(estimate('claude-opus-5-5')).toBe(367_000);
  local({ modelSettings: { 'claude-opus-5-5': { effortLevel: 'high' } } });
  expect(estimate('claude-opus-5-5')).toBe(567_000);
});
