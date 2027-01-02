import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { commandShell } from '../src/sdk/command-shell.ts';
import { LONG } from '../../system/tests/patience.ts';

function program(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o700);
  return path;
}

function written({ noted = false, prefix = false } = {}): string {
  const directory = mkdtempSync(join(tmpdir(), 'rucher-shell-'));
  const notes = join(directory, 'notes');
  mkdirSync(notes);
  if (noted) writeFileSync(join(notes, 'a-note'), '');
  // Stands for `rucher run --noted --`: says it was passed through, then runs what follows.
  const rucher = program(
    join(directory, 'rucher'),
    'while [ "$1" != -- ]; do shift; done; shift; echo noted; exec "$@"',
  );
  const own = prefix ? program(join(directory, 'own'), 'exec /bin/bash -c "$1"') : undefined;
  const env = commandShell(
    { directory, writable: directory, notes, rucher: [rucher] },
    { CLAUDE_CODE_SHELL: '/bin/bash', ...(own ? { CLAUDE_CODE_SHELL_PREFIX: own } : {}) },
  );
  return env.CLAUDE_CODE_SHELL_PREFIX!;
}

// The input is never ended unless some is given: a command that reads it would hang.
function run(
  shell: string,
  command: string,
  { hook = false, input }: { hook?: boolean; input?: string } = {},
): Promise<string> {
  const env = { PATH: process.env.PATH, ...(hook ? { CLAUDE_PROJECT_DIR: tmpdir() } : {}) };
  const child = spawn(shell, [command], { env, timeout: LONG.timeout });
  let output = '';
  child.stdout.on('data', (data) => (output += data));
  if (input !== undefined) child.stdin.end(input);
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      child.stdin.destroy();
      if (code === 0) resolve(output);
      else reject(new Error(`ended on ${code ?? 'the time limit'}`));
    });
  });
}

test.skipIf(process.platform === 'win32').each([
  ['alone', {}, ''],
  ['under a noted command', { noted: true }, 'noted\n'],
  ['with a prefix of the user', { prefix: true }, ''],
  ['noted, with a prefix of the user', { noted: true, prefix: true }, 'noted\n'],
] as const)('no command waits for typing: %s', async (_, options, said) => {
  const shell = written(options);
  expect(await run(shell, 'cat')).toBe(said);
  expect(await run(shell, 'echo one\ncat\necho two')).toBe(`${said}one\ntwo\n`);
  expect(await run(shell, "cat <<'END'\nfrom a here-document\nEND")).toBe(
    `${said}from a here-document\n`,
  );
  expect(await run(shell, 'echo from a pipe | cat')).toBe(`${said}from a pipe\n`);
});

test.skipIf(process.platform === 'win32').each([
  ['as it is', {}],
  ['with a note and a prefix of the user', { noted: true, prefix: true }],
] as const)('a hook still reads its input: %s', async (_, options) => {
  expect(await run(written(options), 'cat', { hook: true, input: 'payload' })).toBe('payload');
});
