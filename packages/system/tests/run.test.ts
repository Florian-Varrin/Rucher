import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { git, runAsync, runCommand, SystemError } from '../src/index.ts';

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

test('an output file takes both outputs, and only its end is given back', async () => {
  const output = join(mkdtempSync(join(tmpdir(), 'rucher-system-')), 'said');
  const script = 'process.stdout.write("out,"); process.stderr.write("err"); process.exit(3)';

  const result = await runAsync('node', ['-e', script], { output, keep: 5 });

  expect(result.status).toBe(3);
  expect(result.stdout.toString()).toBe('t,err');
  expect(readFileSync(output, 'utf8')).toBe('out,err');
});
