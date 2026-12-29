import {
  BUILT_IN_PROFILE_NAMES,
  loadProfiles,
  parseConfig,
  profileDirectories,
  profileLookup,
  profileSource,
  resolveConfig,
  chooseRun,
} from '../src/index.ts';
import { type RucherError } from '@rucher/protocol';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { tempDirectory, userFolder } from './helpers.ts';

function setup() {
  const env = userFolder();
  const workspace = { definition: tempDirectory('definition-') };
  const [user, own] = profileDirectories(env, workspace);
  const write = (where: 'user' | 'workspace', name: string, text: string) => {
    const directory = (where === 'user' ? user : own)!.path;
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${name}.md`), text);
  };
  return { env, workspace, write };
}

function errorOf(fn: () => unknown): RucherError | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error as RucherError;
  }
}

const BOT_PRUDENT = `---
name: bot-prudent
extends: bot
gestures: { commit: human, triage: human }
budget: { tokens: 500k, reviewRounds: 2 }
run: { review: grok-build/grok-4.7 }
---
Bot for client repos: it prepares, I keep triage and commits.
`;

test('the built-in profiles load without problems and carry notes', () => {
  const { env } = setup();
  const profiles = loadProfiles(env);
  expect(profiles.problems).toEqual([]);
  expect([...profiles.resolved.keys()]).toEqual(BUILT_IN_PROFILE_NAMES);
  expect(profiles.top.get('bot')!.body).toContain('task branch');
});

test('the spec example extends bot and keeps only what changes', () => {
  const { env, write } = setup();
  write('user', 'bot-prudent', BOT_PRUDENT);
  const source = profileSource('bot-prudent', undefined, env);
  expect(source.get('autonomy.gestures.commit')).toBe('human');
  expect(source.get('autonomy.gestures.triage')).toBe('human');
  expect(source.get('autonomy.gestures.push')).toBe('auto');
  expect(source.get('deliver')).toEqual({ level: 'pr', target: 'task' });
  expect(source.get('autonomy.budget.tokens')).toBe(500_000);
  expect(source.get('run.kinds.review')).toEqual({ harness: 'grok-build', model: 'grok-4.7' });
  expect(loadProfiles(env).resolved.get('bot-prudent')!.body).toContain('client repos');
});

test('a workspace profile replaces a user one of the same name', () => {
  const { env, workspace, write } = setup();
  write('user', 'calm', '---\nextends: assist\nwaves: { launch: auto }\n---\n');
  write('workspace', 'calm', '---\nextends: calm\ngestures: { read: auto }\n---\n');
  const profiles = loadProfiles(env, workspace);
  expect(profiles.top.get('calm')!.layer).toBe('workspace');
  const source = profileSource('calm', workspace, env);
  expect(source.get('waves.launch')).toBe('auto');
  expect(source.get('autonomy.gestures.read')).toBe('auto');
  expect(profileSource('calm', undefined, env).get('autonomy.gestures.read')).toBe('human');
});

test('a user file may replace a built-in profile', () => {
  const { env, write } = setup();
  write('user', 'off', '---\nextends: off\nwaves: { launch: auto }\n---\n');
  expect(profileSource('off', undefined, env).get('waves.launch')).toBe('auto');
});

test('profile checks: known keys, no profile in a profile, no push of the main branch', () => {
  const { env, write } = setup();
  write('user', 'typo', '---\nextends: off\ngestrues: { commit: human }\n---\n');
  write('user', 'nested', '---\nautonomy: { profile: bot }\n---\n');
  write('user', 'chooser', '---\nautonomy: bot\n---\n');
  write(
    'user',
    'twice',
    '---\ngestures: { read: auto }\nautonomy: { gestures: { read: auto } }\n---\n',
  );
  write('user', 'risky', '---\nextends: auto\ngestures: { commit: auto, push: auto }\n---\n');
  write('user', 'local', '---\nextends: auto\ngestures: { commit: auto }\n---\n');
  write('user', 'loop-a', '---\nextends: loop-b\n---\n');
  write('user', 'loop-b', '---\nextends: loop-a\n---\n');
  write('user', 'orphan', '---\nextends: nobody\n---\n');
  const messages = Object.fromEntries(
    loadProfiles(env).problems.map((problem) => [problem.name, problem.message]),
  );
  expect(messages).toEqual({
    typo: 'unknown key gestrues',
    nested: expect.stringContaining('cannot choose another profile'),
    chooser: expect.stringContaining('cannot choose another profile'),
    twice: 'gestures is set both at the top and under autonomy',
    risky:
      'autonomy.gestures.push: auto needs deliver target task or own, nothing pushes the main branch',
    'loop-a': 'extends cycle through loop-a',
    'loop-b': 'extends cycle through loop-a',
    orphan: 'extends nobody, which is not defined',
  });
});

test('an invalid file is reported under its declared name', () => {
  const { env, write } = setup();
  write('user', 'mine', '---\nname: off\ngestrues: { commit: human }\n---\n');
  const profiles = loadProfiles(env);
  const messages = Object.fromEntries(
    profiles.problems.map((problem) => [problem.name, problem.message]),
  );
  expect(messages.off).toBe('unknown key gestrues');
  expect(messages.mine).toBeUndefined();
  expect(profiles.resolved.has('off')).toBe(false);
});

test('an unknown or invalid profile is refused with CONFIG_INVALID', () => {
  const { env, write } = setup();
  write('user', 'risky', '---\nextends: auto\ngestures: { push: auto }\n---\n');
  const unknown = errorOf(() => profileSource('nope', undefined, env));
  expect(unknown?.code).toBe('CONFIG_INVALID');
  expect(unknown?.message).toBe('no profile named nope: see rucher profiles list');
  const invalid = errorOf(() => profileSource('risky', undefined, env));
  expect(invalid?.code).toBe('CONFIG_INVALID');
  expect(invalid?.message).toContain('risky.md): autonomy.gestures.push');
});

test('the resolver applies a custom profile chosen at a level', () => {
  const { env, workspace, write } = setup();
  write('workspace', 'bot-prudent', BOT_PRUDENT);
  const profiles = profileLookup(loadProfiles(env, workspace));
  const resolved = resolveConfig({
    workspace: parseConfig({ autonomy: 'bot-prudent' }, 'workspace'),
    profiles,
  });
  expect(resolved.problems).toEqual([]);
  expect(resolved.values.get('autonomy.gestures.commit')).toBe('human');
  expect(resolved.sources.get('autonomy.gestures.commit')).toEqual({
    level: 'workspace',
    origin: 'profile bot-prudent',
  });
  expect(
    chooseRun({
      kind: 'review',
      context: 'cold',
      interface: 'rucher',
      config: { workspace: parseConfig({ autonomy: 'bot-prudent' }, 'workspace'), profiles },
    }),
  ).toMatchObject({ harness: 'grok-build', model: 'grok-4.7' });
});

test('a profile cannot set the machine', () => {
  const { env, workspace, write } = setup();
  write('user', 'quiet', '---\nname: quiet\nmachine: { points: 2 }\n---\n');
  expect(loadProfiles(env, workspace).problems).toMatchObject([
    {
      name: 'quiet',
      message: 'machine is a setting of this computer: set it in the global config',
    },
  ]);
});
