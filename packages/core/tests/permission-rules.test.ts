import { reportPath } from '@rucher/system';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  type Carnet,
  createWorkspace,
  guardServerCall,
  openWorkspaceCarnet,
  permissionRule,
  prepareServerNew,
  serverPermissionRule,
} from '../src/index.ts';
import { tempDirectory } from './helpers.ts';

function serverSession(): { carnet: Carnet; session: string; repo: string } {
  const root = tempDirectory('permission-rules-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'shop-api');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      stdio: 'ignore',
    });
  git('init', '-q', '-b', 'develop');
  writeFileSync(join(repo, 'README.md'), 'shop\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  const workspace = createWorkspace('shop', { env, repos: [repo] });
  const carnet = openWorkspaceCarnet(workspace, { env });
  const start = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  return { carnet, session: start.session.id, repo };
}

test('read-only and Carnet tools pass, edits only in the places the row gives', () => {
  const own = { worktree: '/srv/shop/wt', sandbox: '/srv/shop/sandbox', reportPath: '/srv/r.md' };
  expect(permissionRule({ tool: 'Grep' }, {})).toBe('read-only-tool');
  expect(permissionRule({ tool: 'mcp__rucher__agent_done' }, {})).toBe('rucher-tool');
  expect(permissionRule({ tool: 'Edit', filePath: '/srv/shop/wt/a.ts' }, own)).toBe('own-worktree');
  expect(permissionRule({ tool: 'Write', filePath: 'b.ts', cwd: '/srv/shop/sandbox' }, own)).toBe(
    'own-sandbox',
  );
  expect(permissionRule({ tool: 'Write', filePath: '/srv/r.md' }, own)).toBe('own-report');
  expect(permissionRule({ tool: 'Write', filePath: '/srv/shop/a.ts' }, own)).toBeUndefined();
  expect(permissionRule({ tool: 'Bash', command: 'ls' }, own)).toBeUndefined();
  expect(permissionRule({ tool: 'AskUserQuestion' }, own)).toBeUndefined();
  expect(permissionRule({ tool: 'mcp__other__write' }, own)).toBeUndefined();
});

test("a server agent's rules read its row: worktree and report, not the repo", () => {
  const { carnet, session, repo } = serverSession();
  const { agent } = carnet.agents.create(session, {
    name: 'expiry',
    task: 't',
    kind: 'implement',
    cold: true,
    mission: 'm',
  });
  const rule = (filePath: string) =>
    serverPermissionRule(carnet, {
      session,
      agent: agent.id,
      tool: 'Edit',
      input: { file_path: filePath },
    });
  expect(rule(join(agent.worktree!, 'cart.ts'))).toBe('own-worktree');
  expect(rule(reportPath(carnet.workspace!, 'expiry', agent.id))).toBe('own-report');
  expect(rule(join(repo, 'cart.ts'))).toBeUndefined();
  expect(serverPermissionRule(carnet, { session, tool: 'Edit', input: { file_path: 'x' } })).toBe(
    undefined,
  );
});

test('a guard deny is journaled as a rule, an allow is not', () => {
  const { carnet, session, repo } = serverSession();
  const { agent } = carnet.agents.create(session, { name: 'look', task: 't', kind: 'research' });
  const call = (filePath: string) =>
    guardServerCall(carnet, {
      session,
      agent: agent.id,
      tool: 'Write',
      input: { file_path: filePath },
      cwd: repo,
      roots: [],
      access: 'read-only',
    });
  expect(call(reportPath(carnet.workspace!, 'look', agent.id))).toBeUndefined();
  expect(carnet.decisions.list(session)).toEqual([]);
  const verdict = call(join(repo, 'cart.ts'));
  expect(verdict?.decision).toBe('deny');
  const reason = verdict?.reason;
  expect(reason).toContain('limits writes');
  expect(carnet.decisions.list(session)).toEqual([
    expect.objectContaining({
      agentId: agent.id,
      usage: 'permission',
      level: 1,
      actor: 'rule',
      action: 'deny',
      question: { tool: 'Write', input: { file_path: join(repo, 'cart.ts') } },
      answer: { decision: 'deny', rule: 'write-outside-roots', reason },
    }),
  ]);
});

test("the main's writes outside the roots ask the human, unjournaled; agents keep the fence", () => {
  const { carnet, session, repo } = serverSession();
  const guard = (tool: string, input: unknown, agent?: number) =>
    guardServerCall(carnet, {
      session,
      agent,
      tool,
      input,
      cwd: repo,
      roots: [repo],
      access: agent === undefined ? 'main' : 'worktree',
    });
  expect(guard('Write', { file_path: join(repo, 'cart.ts') })).toBeUndefined();
  for (const [tool, input] of [
    ['Write', { file_path: '/etc/rucher-x' }],
    ['Bash', { command: 'echo x > /etc/rucher-x' }],
    ['Bash', { command: 'ls | tee /etc/rucher-x' }],
    ['Bash', { command: 'echo x > "$OUT"' }],
  ] as const) {
    expect(guard(tool, input)).toEqual({
      decision: 'ask',
      reason: expect.stringContaining(repo),
    });
  }
  expect(carnet.decisions.list(session)).toEqual([]);
  const { agent } = carnet.agents.create(session, {
    name: 'expiry',
    task: 't',
    kind: 'implement',
    cold: true,
    mission: 'm',
  });
  expect(guard('Write', { file_path: '/etc/rucher-x' }, agent.id)?.decision).toBe('deny');
  expect(carnet.decisions.list(session)).toHaveLength(1);
});
