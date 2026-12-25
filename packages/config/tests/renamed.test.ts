import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from 'vite-plus/test';
import { kindDirectories, loadKinds, loadProfiles, parseConfig } from '../src/index.ts';
import { tempDirectory, userFolder } from './helpers.ts';

function messageOf(fn: () => unknown): string {
  try {
    fn();
    return '';
  } catch (error) {
    return (error as Error).message;
  }
}

test('a config still saying worktree is refused with the file, the key and the new word', () => {
  for (const [value, key] of [
    [{ deliver: 'worktree' }, 'deliver'],
    [{ deliver: { level: 'worktree' } }, 'deliver.level'],
    [{ deliver: { kinds: { implement: 'worktree' } } }, 'deliver.kinds.implement'],
    [{ deliver: { kinds: { implement: { level: 'worktree' } } } }, 'deliver.kinds.implement.level'],
  ] as const) {
    expect(messageOf(() => parseConfig(value, '/c/config.json'))).toBe(
      `/c/config.json: ${key}: "worktree" is now "isolated"`,
    );
  }
});

test('a kind file still saying worktree is refused with the new word per key', () => {
  const config = tempDirectory('config-');
  const [user] = kindDirectories(config);
  mkdirSync(user!.path, { recursive: true });
  const path = join(user!.path, 'old.md');
  writeFileSync(
    path,
    '---\nextends: implement\nabbr: ol\naccess: [worktree]\nproduces: { declared: [worktree] }\ndeliver: { level: worktree }\n---\nDo it.\n',
  );

  const [problem] = loadKinds(config).problems;

  expect(problem).toMatchObject({ name: 'old', path });
  expect(problem!.message).toContain('access: "worktree" is now "isolated"');
  expect(problem!.message).toContain('produces.declared: "worktree" is now "changes"');
  expect(problem!.message).toContain('deliver.level: "worktree" is now "isolated"');
});

test('a profile file still saying worktree is refused with the file, the key and the new word', () => {
  const env = userFolder();
  const workspace = { definition: tempDirectory('definition-') };
  const directory = join(workspace.definition, 'profiles');
  mkdirSync(directory, { recursive: true });
  const path = join(directory, 'old.md');
  writeFileSync(path, '---\nextends: bot\ndeliver: worktree\n---\n');

  const problem = loadProfiles(env, workspace).problems.find((found) => found.path === path);

  expect(problem?.message).toContain('deliver: "worktree" is now "isolated"');
});
