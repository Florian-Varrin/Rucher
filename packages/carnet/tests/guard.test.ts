import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { guardToolCall, kindOfAgentType } from '../src/guard.ts';

const scratchRoot = '/tmp/claude-1000';
const scratchRoots = [scratchRoot];
const report = `${scratchRoot}/project/session/scratchpad/scout.md`;

test('read-only kinds may write only in the scratchpad', () => {
  for (const kind of ['research', 'plan', 'review'] as const) {
    expect(
      guardToolCall({ kind, toolName: 'Write', filePath: report, scratchRoots }),
    ).toBeUndefined();
    expect(
      guardToolCall({ kind, toolName: 'Edit', filePath: '/repo/src/a.ts', scratchRoots }),
    ).toContain(`the ${kind} contract is read-only`);
    expect(
      guardToolCall({ kind, toolName: 'NotebookEdit', filePath: '/repo/n.ipynb', scratchRoots }),
    ).toBeDefined();
  }
});

test('read-only kinds run any shell command but git commit, push and stash', () => {
  for (const kind of ['research', 'plan', 'review'] as const) {
    const bash = (command: string) =>
      guardToolCall({ kind, toolName: 'Bash', command, cwd: '/repo', scratchRoots });
    for (const command of [
      'git diff HEAD~1',
      'rm -rf dist',
      'echo x > src/a.ts',
      "sed -i 's/a/b/' f",
      'git checkout main',
      'pnpm install',
      'cat a | tee b',
    ]) {
      expect(bash(command), command).toBeUndefined();
    }
    for (const command of [
      'git commit -m x',
      'git push',
      'git stash',
      'git -C /repo commit -m x',
      'git -c user.name=x commit -m x',
    ]) {
      expect(bash(command), command).toContain(
        `the ${kind} contract forbids git commit, push and stash`,
      );
    }
  }
});

test('implement writes only in its worktree and never commits, pushes or stashes', () => {
  const worktree = '/wt/hook';
  const implement = (toolName: string, extra: { filePath?: string; command?: string }) =>
    guardToolCall({ kind: 'implement', toolName, worktree, scratchRoots, cwd: worktree, ...extra });
  expect(implement('Edit', { filePath: '/wt/hook/src/a.ts' })).toBeUndefined();
  expect(implement('Write', { filePath: 'src/b.ts' })).toBeUndefined();
  expect(implement('Write', { filePath: report })).toBeUndefined();
  expect(implement('Edit', { filePath: '/repo/src/a.ts' })).toContain('its worktree /wt/hook');
  expect(implement('Bash', { command: 'pnpm install --frozen-lockfile' })).toBeUndefined();
  expect(implement('Bash', { command: 'git reset --hard abc' })).toBeUndefined();
  for (const command of ['git commit -am x', 'git push', 'git stash']) {
    expect(implement('Bash', { command })).toContain('forbids git commit, push and stash');
  }
  expect(
    guardToolCall({ kind: 'implement', toolName: 'Edit', filePath: '/repo/a.ts', scratchRoots }),
  ).toBeUndefined();
});

test('cold plugin agents are known by their type, whatever the install name', () => {
  expect(kindOfAgentType('rucher:research')).toBe('research');
  expect(kindOfAgentType('rucher-beta:review')).toBe('review');
  expect(kindOfAgentType('research')).toBeUndefined();
  expect(kindOfAgentType('fork')).toBeUndefined();
  expect(kindOfAgentType(undefined)).toBeUndefined();
});

test('any of the scratch roots takes a report, a file not written yet included', () => {
  const roots = [scratchRoot, '/var/folders/x/T/claude-1000'];
  const write = (filePath: string) =>
    guardToolCall({ kind: 'research', toolName: 'Write', filePath, scratchRoots: roots });
  expect(write('/var/folders/x/T/claude-1000/p/s/scratchpad/r.md')).toBeUndefined();
  expect(write(report)).toBeUndefined();
  expect(write('/var/folders/x/T/other/r.md')).toContain('read-only');
});

test('scratch roots and paths are compared as real paths, through a symlink either way', () => {
  const base = mkdtempSync(join(tmpdir(), 'guard-real-'));
  const real = join(base, 'private', 'tmp');
  mkdirSync(join(real, 'claude-1000'), { recursive: true });
  const link = join(base, 'tmp');
  symlinkSync(real, link);
  const write = (filePath: string, root: string) =>
    guardToolCall({ kind: 'plan', toolName: 'Write', filePath, scratchRoots: [root] });
  expect(write(join(real, 'claude-1000/p/s/r.md'), join(link, 'claude-1000'))).toBeUndefined();
  expect(write(join(link, 'claude-1000/p/s/r.md'), join(real, 'claude-1000'))).toBeUndefined();
  expect(write(join(base, 'elsewhere/r.md'), join(link, 'claude-1000'))).toContain('read-only');
});
