import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { kindOfAgentType } from '../src/guard.ts';
import { guardToolCall } from './guard-helpers.ts';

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
      'grep -rn "git commit" docs',
      "rg 'git push' -g '*.md'",
      'git stash list',
      'git stash show -p stash@{0}',
      'git commit-graph verify',
      'echo git commit',
      'ls # git commit',
      `cat > ${report} <<'EOF'\nRun git commit -m x, then git push.\nEOF`,
    ]) {
      expect(bash(command), command).toBeUndefined();
    }
    for (const command of [
      'git commit -m x',
      'git push',
      'git stash',
      'git stash pop',
      'git -C /repo commit -m x',
      'git -c user.name=x commit -m x',
      'git --no-pager commit -m x',
      'git -p push',
      'git -c user.name="A B" commit -m x',
      'git --git-dir=/repo/.git stash',
      'ls && git commit -m x',
      '(git push)',
      'echo $(git stash)',
      'GIT_DIR=x git push',
      'env GIT_DIR=/r git commit',
      'bash -c "git commit -m x"',
      'eval git push',
      'xargs git commit -m x < f',
      'git -c alias.ci=commit ci -m x',
      "git -c 'alias.p=!git push' p",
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
    guardToolCall({
      kind: 'implement',
      toolName,
      isolatedSpace: worktree,
      scratchRoots,
      cwd: worktree,
      ...extra,
    });
  expect(implement('Edit', { filePath: '/wt/hook/src/a.ts' })).toBeUndefined();
  expect(implement('Write', { filePath: 'src/b.ts' })).toBeUndefined();
  expect(implement('Write', { filePath: report })).toBeUndefined();
  expect(implement('Edit', { filePath: '/repo/src/a.ts' })).toContain(
    'its isolated space /wt/hook',
  );
  expect(implement('Bash', { command: 'pnpm install --frozen-lockfile' })).toBeUndefined();
  expect(implement('Bash', { command: 'git reset --hard abc' })).toBeUndefined();
  expect(implement('Bash', { command: 'git stash list' })).toBeUndefined();
  for (const command of ['git commit -am x', 'git push', 'git stash', 'git --no-pager commit']) {
    expect(implement('Bash', { command })).toContain('forbids git commit, push and stash');
  }
  expect(
    guardToolCall({ kind: 'implement', toolName: 'Edit', filePath: '/repo/a.ts', scratchRoots }),
  ).toBeUndefined();
});

test('a cold implement with no worktree writes only the scratchpad', () => {
  const write = (toolName: string, filePath: string) =>
    guardToolCall({ kind: 'implement', toolName, filePath, scratchRoots, unpaired: true });
  expect(write('Write', report)).toBeUndefined();
  expect(write('Edit', '/repo/src/a.ts')).toContain('the implement contract is read-only');
  expect(write('NotebookEdit', '/repo/n.ipynb')).toContain('read-only');
  expect(
    guardToolCall({
      kind: 'implement',
      toolName: 'Bash',
      command: 'git commit -m x',
      scratchRoots,
    }),
  ).toContain('forbids git commit');
  expect(
    guardToolCall({ kind: 'plan', toolName: 'Edit', filePath: '/repo/src/a.ts', scratchRoots }),
  ).toContain('the plan contract is read-only');
  expect(
    guardToolCall({
      kind: 'research',
      toolName: 'Write',
      filePath: '/repo/src/a.ts',
      scratchRoots,
    }),
  ).toContain('the research contract is read-only');
});

test('cold plugin agents are known by their type, whatever the install name', () => {
  expect(kindOfAgentType('rucher:research')).toBe('research');
  expect(kindOfAgentType('rucher-beta:review')).toBe('review');
  expect(kindOfAgentType('rucher:plan')).toBe('plan');
  expect(kindOfAgentType('rucher-beta:implement')).toBe('implement');
  expect(kindOfAgentType('rucher:fork')).toBeUndefined();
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
