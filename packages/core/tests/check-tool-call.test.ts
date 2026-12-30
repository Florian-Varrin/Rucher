import { expect, test } from 'vite-plus/test';
import type { Agent } from '@rucher/carnet';
import { builtInDef } from './helpers.ts';
import {
  type Access,
  type CallContext,
  checkToolCall,
  type DenyRule,
  builtInAccess,
  scratchRoots,
  type ToolCall,
  toolCallOf,
} from '../src/index.ts';

const scratch = '/tmp/claude-1000';
const report = `${scratch}/s/1/scratchpad/r.md`;
const base: CallContext = { label: 'the test contract', scratchRoots: [scratch] };

function ruleOf(
  access: Access,
  call: ToolCall,
  ctx: Partial<CallContext> = {},
): DenyRule | 'allow' {
  const verdict = checkToolCall(access, call, { ...base, ...ctx });
  return verdict.allow ? 'allow' : verdict.rule;
}

const write = (filePath: string): ToolCall => ({ tool: 'Write', filePath });
const bash = (command: string, cwd = '/repo'): ToolCall => ({ tool: 'Bash', command, cwd });

test('built-in kinds map onto access', () => {
  expect(['research', 'plan', 'review', 'implement', 'nope'].map(builtInAccess)).toEqual([
    'read-only',
    'read-only',
    'read-only',
    'isolated',
    undefined,
  ]);
});

test('read-only access writes only the scratchpad, git publishing denied', () => {
  expect(ruleOf('read-only', write(report))).toBe('allow');
  expect(ruleOf('read-only', write('/repo/a.ts'))).toBe('write-read-only');
  expect(ruleOf('read-only', bash('git status'))).toBe('allow');
  expect(ruleOf('read-only', bash('git commit -m x'))).toBe('git-publish');
  expect(ruleOf('read-only', { tool: 'Read', filePath: '/repo/a.ts' })).toBe('allow');
});

test('read-only access with a sandbox writes and commits there, never pushes', () => {
  const ctx = { sandbox: '/sandboxes/spike' };
  expect(ruleOf('read-only', write('/sandboxes/spike/a.ts'), ctx)).toBe('allow');
  expect(ruleOf('read-only', write('/repo/a.ts'), ctx)).toBe('write-outside-sandbox');
  expect(ruleOf('read-only', bash('git commit -m x', '/sandboxes/spike'), ctx)).toBe('allow');
  expect(ruleOf('read-only', bash('git commit -m x'), ctx)).toBe('git-outside-sandbox');
  expect(ruleOf('read-only', bash('git push', '/sandboxes/spike'), ctx)).toBe('git-push');
});

test('isolated access writes its isolated space and never commits, even with a sandbox', () => {
  const ctx = { isolatedSpace: '/wt/a', sandbox: '/sandboxes/a' };
  expect(ruleOf('isolated', write('/wt/a/src/x.ts'), ctx)).toBe('allow');
  expect(ruleOf('isolated', write(report), ctx)).toBe('allow');
  expect(ruleOf('isolated', write('/repo/x.ts'), ctx)).toBe('write-outside-isolated-space');
  expect(ruleOf('isolated', write(report))).toBe('allow');
  expect(ruleOf('isolated', write('/repo/x.ts'))).toBe('allow');
  expect(ruleOf('isolated', write(report), { unpaired: true })).toBe('allow');
  expect(ruleOf('isolated', write('/repo/x.ts'), { unpaired: true })).toBe('write-read-only');
  expect(ruleOf('isolated', bash('git stash', '/sandboxes/a'), ctx)).toBe('git-publish');
});

test('main access leaves writes alone and checks launches', () => {
  const named = {
    name: 'cache',
    kind: 'plan',
    context: null,
    kindDef: builtInDef('plan') as Agent['kindDef'],
  } as Agent;
  expect(ruleOf('main', write('/repo/a.ts'))).toBe('allow');
  expect(ruleOf('main', bash('git push'))).toBe('allow');
  expect(ruleOf('main', { tool: 'Agent', subagentType: 'Plan' }, { launch: {} })).toBe(
    'built-in-plan',
  );
  expect(ruleOf('main', { tool: 'EnterPlanMode' }, { launch: { pendingPlan: named } })).toBe(
    'plan-mode',
  );
  expect(
    ruleOf('main', { tool: 'Agent', subagentType: 'general-purpose' }, { launch: { named } }),
  ).toBe('launch-type');
  expect(ruleOf('main', { tool: 'Agent', subagentType: 'fork' }, { launch: { named } })).toBe(
    'allow',
  );
});

test('a deny carries the context label in its reason', () => {
  const verdict = checkToolCall('read-only', write('/repo/a.ts'), base);
  expect(verdict).toEqual({
    allow: false,
    rule: 'write-read-only',
    reason: 'the test contract is read-only: write only to the report in your scratchpad',
  });
});

test('toolCallOf reads a raw tool input', () => {
  expect(toolCallOf('NotebookEdit', { notebook_path: '/n.ipynb' }, '/repo')).toEqual({
    tool: 'NotebookEdit',
    filePath: '/n.ipynb',
    command: undefined,
    cwd: '/repo',
    subagentType: undefined,
  });
  expect(toolCallOf('Bash', { command: 'ls' }).command).toBe('ls');
  expect(toolCallOf('Agent', { subagent_type: 'fork' }).subagentType).toBe('fork');
  expect(toolCallOf('Write', null).filePath).toBeUndefined();
});

test('scratchRoots includes the configured temporary folder', () => {
  const roots = scratchRoots({ CLAUDE_CODE_TMPDIR: '/custom' });
  expect(roots[0]).toMatch(/^\/custom\/claude-\d+$/);
  expect(new Set(roots).size).toBe(roots.length);
});

test('roots, when given, fence file and shell writes for every access, main included', () => {
  const ctx = { roots: ['/work/run', '/work/shop-api'] };
  expect(ruleOf('main', write('/work/shop-api/a.ts'), ctx)).toBe('allow');
  expect(ruleOf('main', write('/etc/passwd'), ctx)).toBe('write-outside-roots');
  expect(ruleOf('main', write(report), ctx)).toBe('allow');
  expect(ruleOf('main', { tool: 'Read', filePath: '/etc/passwd' }, ctx)).toBe('allow');
  expect(ruleOf('main', bash('echo x > /etc/x'), ctx)).toBe('write-outside-roots');
  expect(ruleOf('main', bash('echo x >> /work/run/notes.txt'), ctx)).toBe('allow');
  expect(ruleOf('main', bash('cd /work/shop-api && echo x > out.txt'), ctx)).toBe('allow');
  expect(ruleOf('main', bash('cd /tmp/elsewhere && echo x > out.txt'), ctx)).toBe(
    'write-outside-roots',
  );
  expect(ruleOf('main', bash('pnpm test 2>&1 > /dev/null'), ctx)).toBe('allow');
  expect(ruleOf('main', bash('ls | tee -a /etc/list'), ctx)).toBe('write-outside-roots');
  expect(ruleOf('main', bash('echo x > "$OUT"'), ctx)).toBe('write-outside-roots');
  expect(ruleOf('main', bash('cat < /etc/passwd'), ctx)).toBe('allow');
  expect(ruleOf('main', bash("echo '> /etc/x'"), ctx)).toBe('allow');
  expect(ruleOf('main', bash('bash -c "echo x > /etc/x"'), ctx)).toBe('write-outside-roots');
  expect(
    ruleOf('isolated', write('/elsewhere/a.ts'), { ...ctx, isolatedSpace: '/elsewhere' }),
  ).toBe('write-outside-roots');
  expect(ruleOf('main', write('/etc/passwd'))).toBe('allow');
});
