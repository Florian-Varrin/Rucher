import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import type { RunnerEvent } from '@rucher/protocol';
import { PROCESS_MARK } from '@rucher/system';
import { claudeCodeHarness } from '../src/sdk/index.ts';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

// The real SDK runs a script standing for Claude Code.
async function run(script: string, cwd?: (root: string) => string) {
  const root = mkdtempSync(join(tmpdir(), 'spawn-'));
  folders.push(root);
  const claude = join(root, 'claude');
  writeFileSync(claude, `#!/bin/sh\n${script}\n`);
  chmodSync(claude, 0o755);
  const started: unknown[][] = [];
  const harness = claudeCodeHarness({
    path: claude,
    env: { PATH: process.env.PATH, HOME: root, CLAUDE_CONFIG_DIR: root },
    writeFence: false,
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
      stop: () => undefined,
      processStarted: (...args) => started.push(args),
    },
  });
  const runner = harness.start({
    cwd: cwd?.(root) ?? root,
    dirs: [],
    systemAppend: '',
    env: { RUCHER_SESSION_ID: 's1' },
    agent: { session: 's1', id: 7 },
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
    access: 'main',
    roots: [root],
    permissionMode: 'default',
  });
  const events: RunnerEvent[] = [];
  for await (const event of runner.events()) events.push(event);
  await runner.close();
  const error = events.find((event) => event.type === 'error')?.message;
  return { root, started, error };
}

const unix = test.skipIf(process.platform === 'win32');

unix('the process is reported with its mark, and a death keeps what it said', async () => {
  const { root, started, error } = await run(
    `printf '%s %s %s' "$$" "$${PROCESS_MARK}" "$RUCHER_SESSION_ID" > seen\necho 'no credits left' >&2\nexit 3`,
  );
  const [pid, mark, session] = readFileSync(join(root, 'seen'), 'utf8').split(' ');
  expect(started).toEqual([['s1', 7, Number(pid), mark]]);
  expect(mark).toMatch(/^[0-9a-f-]{36}$/);
  expect(session).toBe('s1');
  expect(error).toContain('exited with code 3');
  expect(error).toContain('stderr: no credits left');
});

unix('what is said just after the exit is waited for', async () => {
  const { error } = await run(`(sleep 0.3; echo 'said late' >&2) &\nexit 3`);
  expect(error).toContain('stderr: said late');
});

unix('a program left running can still write to stderr', async () => {
  const { root } = await run(`(sleep 2; echo more >&2; touch survived) &\nexit 3`);
  await vi.waitFor(() => expect(existsSync(join(root, 'survived'))).toBe(true), { timeout: 4000 });
});

unix('a missing working folder is said to be missing', async () => {
  const { error } = await run('exit 0', (root) => join(root, 'removed'));
  expect(error).toMatch(/working directory does not exist: .*removed$/);
});

test('a close answers only once the process is gone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spawn-'));
  folders.push(root);
  const claude = join(root, 'claude');
  const gone = join(root, 'gone');
  // Takes its time to leave once its input ends.
  writeFileSync(claude, `#!/bin/sh\ncat >/dev/null\nsleep 0.5\ntouch '${gone}'\n`);
  chmodSync(claude, 0o755);
  const harness = claudeCodeHarness({
    path: claude,
    env: { PATH: process.env.PATH, HOME: root, CLAUDE_CONFIG_DIR: root },
    writeFence: false,
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
      stop: () => undefined,
    },
  });
  const runner = harness.start({
    cwd: root,
    dirs: [],
    systemAppend: '',
    env: {},
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
    access: 'main',
    roots: [root],
    permissionMode: 'default',
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  await runner.close();
  expect(existsSync(gone)).toBe(true);
});
