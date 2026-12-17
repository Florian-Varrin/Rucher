import { profileDirectories } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWorkspace } from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import { configCheck, configShow } from '../src/commands/config.ts';
import { profilesCheck, profilesList, profilesShow } from '../src/commands/profiles.ts';
import { makeIo, tempDirectory } from './helpers.ts';

function setup() {
  const env = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_CONFIG_DIR: tempDirectory('claude-') };
  const workspace = createWorkspace('shop', { env });
  const [user, own] = profileDirectories(rucherPaths(env).config, workspace);
  const write = (where: 'user' | 'workspace', name: string, text: string) => {
    const directory = (where === 'user' ? user : own)!.path;
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${name}.md`), text);
  };
  const file = join(workspace.definition, 'workspace.json');
  const writeWorkspace = (extra: Record<string, unknown>) =>
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...extra }));
  return { env, write, writeWorkspace };
}

const PRUDENT =
  '---\nname: bot-prudent\nextends: bot\ngestures: { commit: human }\n---\nKeeps commits.\n';

test('profiles list shows every layer with its notes', () => {
  const { env, write } = setup();
  write('user', 'bot-prudent', PRUDENT);
  write('workspace', 'broken', '---\nextends: nobody\n---\n');
  const io = makeIo({ env });
  expect(profilesList(io, { workspace: 'shop' })).toBe(0);
  const output = io.output.join('');
  expect(output).toMatch(/off\s+built-in\s+Every gesture is yours/);
  expect(output).toMatch(/bot-prudent\s+user\s+Keeps commits\. extends bot/);
  expect(output).toMatch(/broken\s+workspace.*invalid/);
  const json = makeIo({ env });
  expect(profilesList(json, { json: true })).toBe(0);
  expect(JSON.parse(json.output.join('')).map((row: { name: string }) => row.name)).toEqual([
    'off',
    'assist',
    'auto',
    'bot',
    'bot-prudent',
  ]);
});

test('profiles show names the definition that set each inherited key', () => {
  const { env, write } = setup();
  write('user', 'bot-prudent', PRUDENT);
  const io = makeIo({ env });
  expect(profilesShow(io, 'bot-prudent')).toBe(0);
  const output = io.output.join('');
  expect(output).toContain('bot-prudent (user) → bot (built-in)');
  expect(output).toContain('autonomy.gestures.commit = human\n');
  expect(output).toContain('autonomy.gestures.push = auto  bot');
  expect(output).toContain('Keeps commits.');
  const missing = makeIo({ env });
  expect(profilesShow(missing, 'nope')).toBe(1);
  expect(missing.errors.join('')).toContain('no profile named nope');
});

test('profiles check and config check report invalid profiles', () => {
  const { env, write } = setup();
  const ok = makeIo({ env });
  expect(profilesCheck(ok)).toBe(0);
  expect(ok.output.join('')).toBe('profiles ok\n');
  write('workspace', 'risky', '---\nextends: auto\ngestures: { commit: auto }\n---\n');
  const io = makeIo({ env });
  expect(profilesCheck(io)).toBe(1);
  expect(io.errors.join('')).toContain(
    'risky.md: autonomy.gestures.commit: auto needs deliver target task or own',
  );
  const config = makeIo({ env });
  expect(configCheck(config)).toBe(1);
  expect(config.errors.join('')).toContain('risky.md: autonomy.gestures.commit');
});

test('config resolves a workspace that chooses a custom profile', () => {
  const { env, write, writeWorkspace } = setup();
  write('workspace', 'bot-prudent', PRUDENT);
  writeWorkspace({ autonomy: 'bot-prudent' });
  const io = makeIo({ env });
  expect(configShow(io, { workspace: 'shop', sources: true })).toBe(0);
  expect(io.output.join('')).toContain(
    'autonomy.gestures.commit = human  workspace · profile bot-prudent',
  );
  expect(configCheck(makeIo({ env }))).toBe(0);
});
