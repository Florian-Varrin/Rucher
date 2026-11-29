import { expect, test } from 'vite-plus/test';
import { guardToolCall, kindOfAgentType } from '../src/guard.ts';

const scratchRoot = '/tmp/claude-1000';
const report = `${scratchRoot}/project/session/scratchpad/scout.md`;

test('read-only kinds may write only in the scratchpad', () => {
  for (const kind of ['research', 'analyze', 'review'] as const) {
    expect(
      guardToolCall({ kind, toolName: 'Write', filePath: report, scratchRoot }),
    ).toBeUndefined();
    expect(
      guardToolCall({ kind, toolName: 'Edit', filePath: '/repo/src/a.ts', scratchRoot }),
    ).toContain(`the ${kind} contract is read-only`);
    expect(
      guardToolCall({ kind, toolName: 'NotebookEdit', filePath: '/repo/n.ipynb', scratchRoot }),
    ).toBeDefined();
  }
});

test('read-only kinds run reading shell commands but not writing ones', () => {
  const bash = (command: string) =>
    guardToolCall({ kind: 'analyze', toolName: 'Bash', command, cwd: '/repo', scratchRoot });
  for (const command of [
    'git diff HEAD~1',
    'grep -rn foo src 2>/dev/null',
    'pnpm test > /dev/null 2>&1',
    `git log > ${scratchRoot}/x/log.txt`,
    'pnpm exec vp test',
    'ls -la',
  ]) {
    expect(bash(command), command).toBeUndefined();
  }
  for (const command of [
    'rm -rf dist',
    'echo x > src/a.ts',
    'echo x >> notes.md',
    "sed -i 's/a/b/' f",
    'git commit -m x',
    'git checkout main',
    'pnpm install',
    'cat a | tee b',
  ]) {
    expect(bash(command), command).toContain('the analyze contract is read-only');
  }
});

test('a > inside quotes or in => and >= is not a redirect', () => {
  const bash = (command: string) =>
    guardToolCall({ kind: 'analyze', toolName: 'Bash', command, cwd: '/repo', scratchRoot });
  for (const command of [
    `node -e "const q = (s) => s; console.log(q('a'))"`,
    `node -e 'if (a >= 2) console.log(a)'`,
    "awk '$1 > 3' data.txt",
    'grep -n "a > b" src/x.ts',
    'test 3 -gt 2 && echo "x->y"',
  ]) {
    expect(bash(command), command).toBeUndefined();
  }
  for (const command of [`node -e "x" > out.txt`, `echo '>' > notes.md`]) {
    expect(bash(command), command).toContain('the analyze contract is read-only');
  }
});

test('implement writes only in its worktree and never commits, pushes or stashes', () => {
  const worktree = '/wt/hook';
  const implement = (toolName: string, extra: { filePath?: string; command?: string }) =>
    guardToolCall({ kind: 'implement', toolName, worktree, scratchRoot, cwd: worktree, ...extra });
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
    guardToolCall({ kind: 'implement', toolName: 'Edit', filePath: '/repo/a.ts', scratchRoot }),
  ).toBeUndefined();
});

test('cold plugin agents are known by their type, whatever the install name', () => {
  expect(kindOfAgentType('rucher:research')).toBe('research');
  expect(kindOfAgentType('rucher-beta:review')).toBe('review');
  expect(kindOfAgentType('research')).toBeUndefined();
  expect(kindOfAgentType('fork')).toBeUndefined();
  expect(kindOfAgentType(undefined)).toBeUndefined();
});
