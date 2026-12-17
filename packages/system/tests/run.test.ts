import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { git, runCommand, SystemError } from '../src/index.ts';

test('a command gives its status and output, and git fails with its stderr', () => {
  expect(runCommand('node', ['-e', 'process.stdout.write("hi"); process.exit(3)'])).toMatchObject({
    status: 3,
    stdout: 'hi',
  });
  const folder = mkdtempSync(join(tmpdir(), 'rucher-system-'));
  expect(() => git(folder, ['status'])).toThrowError(SystemError);
  expect(() => git(folder, ['status'])).toThrowError(/not a git repository/);
  git(folder, ['init', '-q']);
  expect(git(folder, ['status', '--porcelain'])).toBe('');
});
