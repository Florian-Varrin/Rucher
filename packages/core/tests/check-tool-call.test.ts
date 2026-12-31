import { describe, expect, test } from 'vite-plus/test';
import type { Agent } from '@rucher/carnet';
import { builtInDef } from './helpers.ts';
import { GUARDED_HARNESSES } from './guard-harnesses.ts';
import {
  type Access,
  type CallContext,
  checkToolCall,
  type DenyRule,
  builtInAccess,
  scratchRoots,
  type ToolCall,
} from '../src/index.ts';

const scratch = '/tmp/claude-1000';
const report = `${scratch}/s/1/scratchpad/r.md`;
const base: CallContext = { label: 'the test contract', scratchRoots: [scratch] };

test('built-in kinds map onto access', () => {
  expect(['research', 'plan', 'review', 'implement', 'nope'].map(builtInAccess)).toEqual([
    'read-only',
    'read-only',
    'read-only',
    'isolated',
    undefined,
  ]);
});

describe.each(GUARDED_HARNESSES)('$dialect.id', (harness) => {
  const { dialect } = harness;
  const launcher = dialect.launcher!;
  const callOf = ([tool, input]: [string, object], cwd?: string) =>
    dialect.toolCall(tool, input, cwd);
  const write = (filePath: string) => callOf(harness.write(filePath));
  const read = (filePath: string) => callOf(harness.read(filePath));
  const bash = (command: string, cwd = '/repo') => callOf(harness.shell(command), cwd);
  const spawn = (type: 'fork' | 'built-in plan' | 'other') => callOf(harness.spawn(type));
  const enterPlan = callOf(harness.enterPlan);

  function ruleOf(
    access: Access,
    call: ToolCall,
    ctx: Partial<CallContext> = {},
  ): DenyRule | 'allow' {
    const verdict = checkToolCall(access, call, { ...base, ...ctx });
    return verdict.allow ? 'allow' : verdict.rule;
  }

  test('read-only access writes only the scratchpad, git publishing denied', () => {
    expect(ruleOf('read-only', write(report))).toBe('allow');
    expect(ruleOf('read-only', write('/repo/a.ts'))).toBe('write-read-only');
    expect(ruleOf('read-only', bash('git status'))).toBe('allow');
    expect(ruleOf('read-only', bash('git commit -m x'))).toBe('git-publish');
    expect(ruleOf('read-only', read('/repo/a.ts'))).toBe('allow');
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
    expect(ruleOf('main', spawn('built-in plan'), { launch: { launcher } })).toBe('built-in-plan');
    expect(ruleOf('main', enterPlan, { launch: { launcher, pendingPlan: named } })).toBe(
      'plan-mode',
    );
    expect(ruleOf('main', spawn('other'), { launch: { launcher, named } })).toBe('launch-type');
    expect(ruleOf('main', spawn('fork'), { launch: { launcher, named } })).toBe('allow');
  });

  test('a deny carries the context label in its reason', () => {
    const verdict = checkToolCall('read-only', write('/repo/a.ts'), base);
    expect(verdict).toEqual({
      allow: false,
      rule: 'write-read-only',
      reason: 'the test contract is read-only: write only to the report in your scratchpad',
    });
  });

  test('roots, when given, fence file and shell writes for every access, main included', () => {
    const ctx = { roots: ['/work/run', '/work/shop-api'] };
    expect(ruleOf('main', write('/work/shop-api/a.ts'), ctx)).toBe('allow');
    expect(ruleOf('main', write('/etc/passwd'), ctx)).toBe('write-outside-roots');
    expect(ruleOf('main', write(report), ctx)).toBe('allow');
    expect(ruleOf('main', read('/etc/passwd'), ctx)).toBe('allow');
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

  test('the temporary folders are the harness own', () => {
    const [root] = scratchRoots({}, dialect.id);
    expect(dialect.temporaryRoots({})[0]).toBe(root);
    expect(ruleOf('read-only', write(`${root}/r.md`), { scratchRoots: [root!] })).toBe('allow');
  });
});

test('a Claude Code call reads from its raw input', () => {
  const { dialect } = GUARDED_HARNESSES[0]!;
  expect(dialect.toolCall('NotebookEdit', { notebook_path: '/n.ipynb' }, '/repo')).toMatchObject({
    action: 'write-file',
    filePath: '/n.ipynb',
    cwd: '/repo',
  });
  expect(dialect.toolCall('Bash', { command: 'ls' }).command).toBe('ls');
  expect(dialect.toolCall('Agent', { subagent_type: 'fork' }).fork).toBe(true);
  expect(dialect.toolCall('Write', null).filePath).toBeUndefined();
  expect(dialect.toolCall('constructor', {}).action).toBe('other');
});

test('scratchRoots includes the configured temporary folder', () => {
  const roots = scratchRoots({ CLAUDE_CODE_TMPDIR: '/custom' });
  expect(roots[0]).toMatch(/^\/custom\/claude-\d+$/);
  expect(new Set(roots).size).toBe(roots.length);
});
