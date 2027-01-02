import { globalConfigPath, keysPath, lastValidGlobalPath } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { claudeCodeDialect } from '../../harness-claude-code/src/claude-code-dialect.ts';
import {
  checkToolCall,
  contextSettings,
  createWorkspace,
  keysReveal,
  keysSet,
  resolvedConfig,
  settingsList,
  settingsReset,
  settingsSet,
  settingsUndo,
} from '../src/index.ts';
import { testHome } from './helpers.ts';

const SECRET = 'secret-value-not-real';

function setup() {
  const env = testHome();
  const config = rucherPaths(env).config;
  mkdirSync(config, { recursive: true });
  const global = globalConfigPath(config);
  writeFileSync(global, '{}\n');
  return { env, config, global, keys: keysPath(config) };
}

function holdsSecret(text: string): boolean {
  return text.includes(SECRET);
}

test('a stored key is mode 600, masked on the page, and shown only on reveal', () => {
  const { env, global, keys } = setup();
  expect(keysSet(env, { id: 'typesafe', value: SECRET })).toEqual({ id: 'typesafe', set: true });
  expect(statSync(keys).mode & 0o777).toBe(0o600);
  expect(readFileSync(keys, 'utf8')).toContain(SECRET);
  expect(holdsSecret(readFileSync(global, 'utf8'))).toBe(false);

  const page = settingsList(env, {});
  const row = page.settings.find((entry) => entry.key === 'providers.typesafe');
  expect(row?.control).toBe('key');
  expect(row?.value).toEqual({ id: 'typesafe', set: true, variable: null });
  expect(holdsSecret(JSON.stringify(page))).toBe(false);

  expect(keysReveal(env, { id: 'typesafe' })).toEqual({
    id: 'typesafe',
    set: true,
    value: SECRET,
    variable: null,
  });
});

test('an environment key shows the variable and is not copied', () => {
  const { env, keys, global } = setup();
  writeFileSync(
    global,
    `${JSON.stringify({ providers: { cloudflare: { token: 'env:CF_API_TOKEN' } } }, null, 2)}\n`,
  );
  env.CF_API_TOKEN = SECRET;
  const page = settingsList(env, {});
  const row = page.settings.find((entry) => entry.key === 'providers.cloudflare.token');
  expect(row?.control).toBe('env');
  expect(row?.value).toEqual({ id: 'cloudflare', variable: 'CF_API_TOKEN', found: true });
  expect(holdsSecret(JSON.stringify(page))).toBe(false);
  expect(existsSync(keys)).toBe(false);
  expect(() => keysSet(env, { id: 'cloudflare', value: SECRET })).toThrow('does not copy it');
  expect(keysReveal(env, { id: 'cloudflare' })).toEqual({
    id: 'cloudflare',
    set: true,
    value: null,
    variable: 'CF_API_TOKEN',
  });
  expect(existsSync(keys)).toBe(false);
});

test('the key is absent from config, last valid copies, and a settings write', () => {
  const { env, global, keys } = setup();
  keysSet(env, { id: 'typesafe', value: SECRET });
  settingsSet(env, { key: 'systemOne.light', value: 'harness-small' });
  expect(holdsSecret(readFileSync(global, 'utf8'))).toBe(false);
  const kept = lastValidGlobalPath(rucherPaths(env).state);
  if (existsSync(kept)) expect(holdsSecret(readFileSync(kept, 'utf8'))).toBe(false);
  expect(holdsSecret(JSON.stringify(settingsList(env, { workspace: undefined })))).toBe(false);
  expect(holdsSecret(JSON.stringify([...resolvedConfig(env, null).values]))).toBe(false);
  chmodSync(keys, 0o644);
  settingsList(env, {});
  expect(statSync(keys).mode & 0o777).toBe(0o600);
});

test('a broken config keeps the memory of the harness as last set', () => {
  const { env, global } = setup();
  const kept = lastValidGlobalPath(rucherPaths(env).state);
  mkdirSync(dirname(kept), { recursive: true });
  writeFileSync(kept, '{"context":{"harnessMemory":true}}');
  mkdirSync(dirname(global), { recursive: true });
  writeFileSync(global, '{');
  expect(contextSettings({ env, workspace: null }).harnessMemory).toBe(true);
});

test('the System One page lists the models with their versions, providers on the global page', () => {
  const { env } = setup();
  const global = settingsList(env, {});
  const keys = global.settings.filter((row) => row.category === 'systemOne').map((row) => row.key);
  expect(keys).toEqual([
    'decide.model',
    'systemOne.light',
    'systemOne.dictation',
    'providers.cloudflare.account',
    'providers.cloudflare.token',
    'providers.typesafe',
    'providers.ollama.url',
  ]);
  expect(global.settings.find((row) => row.key === 'decide.model')?.version).toBe('0.11');
  expect(global.settings.find((row) => row.key === 'systemOne.light')?.version).toBe('0.11');
  expect(global.settings.find((row) => row.key === 'systemOne.dictation')?.version).toBe('0.14');
});

test('a workspace page keeps the models and leaves the providers out', () => {
  const { env } = setup();
  createWorkspace('shop', { env });
  const page = settingsList(env, { workspace: 'shop' });
  const keys = page.settings.filter((row) => row.category === 'systemOne').map((row) => row.key);
  expect(keys).toEqual(['decide.model', 'systemOne.light', 'systemOne.dictation']);
});

test('keys.json is mode 600 even with umask 002', () => {
  const { env, keys } = setup();
  const previous = process.umask(0o002);
  try {
    keysSet(env, { id: 'typesafe', value: SECRET });
    expect(statSync(keys).mode & 0o777).toBe(0o600);
  } finally {
    process.umask(previous);
  }
});

test('keys.set refuses a broken config.json', () => {
  const { env, global, keys } = setup();
  writeFileSync(global, '{');
  expect(() => keysSet(env, { id: 'typesafe', value: SECRET })).toThrow('invalid JSON');
  expect(existsSync(keys)).toBe(false);
});

test('a broken keys.json stays on the key row when the default variable is set', () => {
  const { env, keys } = setup();
  writeFileSync(keys, '{');
  env.TYPESAFE_API_KEY = SECRET;
  const row = settingsList(env, {}).settings.find((entry) => entry.key === 'providers.typesafe');
  expect(row?.control).toBe('key');
  expect(row?.error).toMatch(/keys\.json/);
  expect(holdsSecret(JSON.stringify(row))).toBe(false);
});

test('undoing a decider reset restores the path that was written', () => {
  const { env, global } = setup();
  writeFileSync(global, `${JSON.stringify({ decide: { model: 'typesafe/jev' } }, null, 2)}\n`);
  const reset = settingsReset(env, { key: 'decide.model' });
  settingsUndo(env, { token: reset.undo! });
  expect(JSON.parse(readFileSync(global, 'utf8'))).toEqual({ decide: { model: 'typesafe/jev' } });
});

test('the guard refuses a read of keys.json for the main session too', () => {
  const { env, keys, config } = setup();
  writeFileSync(keys, '{}\n');
  const ctx = { label: 'the main session', scratchRoots: [] as string[], env };
  expect(checkToolCall('main', { action: 'other', filePath: keys }, ctx)).toMatchObject({
    allow: false,
    rule: 'keys-file',
  });
  expect(
    checkToolCall('main', { action: 'other', filePath: 'keys.json', cwd: config }, ctx),
  ).toMatchObject({ allow: false, rule: 'keys-file' });
  const link = join(config, 'alias.json');
  symlinkSync(keys, link);
  expect(checkToolCall('main', { action: 'other', filePath: link }, ctx)).toMatchObject({
    allow: false,
    rule: 'keys-file',
  });
  const grep = claudeCodeDialect.toolCall('Grep', { pattern: 'token' }, config);
  expect(checkToolCall('main', grep, ctx)).toMatchObject({ allow: false, rule: 'keys-file' });
  expect(
    checkToolCall(
      'main',
      claudeCodeDialect.toolCall('Grep', { pattern: 'token', path: '/' }, '/'),
      ctx,
    ),
  ).toMatchObject({ allow: false, rule: 'keys-file' });
  expect(
    checkToolCall('main', claudeCodeDialect.toolCall('Glob', { pattern: '*' }, '/'), ctx),
  ).toEqual({ allow: true });
  expect(
    checkToolCall('main', claudeCodeDialect.toolCall('mcp__example__get', { path: '/' }, '/'), ctx),
  ).toEqual({ allow: true });
  expect(checkToolCall('main', { action: 'shell', command: `cat ${keys}` }, ctx)).toEqual({
    allow: true,
  });
  expect(dirname(keys)).toBe(config);
});
