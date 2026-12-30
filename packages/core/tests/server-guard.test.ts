import { reportPath } from '@rucher/system';
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  type Carnet,
  createWorkspace,
  guardServerCall,
  openWorkspaceCarnet,
  prepareServerNew,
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

test('a deny is journaled as a rule, an allow is not; git publishing is denied fenced or not', () => {
  const { carnet, session, repo } = serverSession();
  const { agent } = carnet.agents.create(session, { name: 'look', task: 't', kind: 'research' });
  const call = (tool: string, input: unknown, fenced: boolean) =>
    guardServerCall(carnet, {
      session,
      agent: agent.id,
      tool,
      input,
      cwd: repo,
      access: 'read-only',
      fenced,
    });
  const report = reportPath(carnet.workspace!, 'look', agent.id);
  expect(call('Write', { file_path: report }, true)).toBeUndefined();
  expect(carnet.decisions.list(session)).toEqual([]);
  const file = join(repo, 'cart.ts');
  const verdict = call('Write', { file_path: file }, true);
  expect(verdict?.decision).toBe('deny');
  expect(verdict?.reason).toContain('read-only');
  expect(carnet.decisions.list(session)).toEqual([
    expect.objectContaining({
      agentId: agent.id,
      usage: 'permission',
      level: 1,
      actor: 'rule',
      action: 'deny',
      answer: { decision: 'deny', rule: 'write-read-only', reason: verdict?.reason },
    }),
  ]);
  for (const fenced of [true, false]) {
    expect(call('Bash', { command: 'git commit -m x' }, fenced)?.decision).toBe('deny');
  }
});

test('shell redirects are checked only for an unfenced agent', () => {
  const { carnet, session, repo } = serverSession();
  const { agent } = carnet.agents.create(session, {
    name: 'expiry',
    task: 't',
    kind: 'implement',
    cold: true,
    mission: 'm',
  });
  const redirect = (fenced: boolean) =>
    guardServerCall(carnet, {
      session,
      agent: agent.id,
      tool: 'Bash',
      input: { command: 'echo x > /etc/rucher-x' },
      cwd: agent.isolatedSpace!,
      access: 'isolated',
      fenced,
    });
  expect(redirect(true)).toBeUndefined();
  expect(redirect(false)?.decision).toBe('deny');
  expect(repo).toBeTruthy();
});

test("the main is never asked or fenced, but cannot write in an open agent's zone", () => {
  const { carnet, session, repo } = serverSession();
  const guard = (tool: string, input: unknown, agent?: number) =>
    guardServerCall(carnet, {
      session,
      agent,
      tool,
      input,
      cwd: repo,
      access: agent === undefined ? 'main' : 'isolated',
      fenced: true,
    });
  expect(guard('Write', { file_path: '/etc/rucher-x' })).toBeUndefined();
  expect(guard('Bash', { command: 'git commit -m x' })).toBeUndefined();
  const { agent } = carnet.agents.create(session, {
    name: 'expiry',
    task: 't',
    kind: 'implement',
    cold: true,
    mission: 'm',
  });
  const other = carnet.agents.create(session, {
    name: 'other',
    task: 't',
    kind: 'implement',
    cold: true,
    mission: 'm',
  }).agent;
  const inZone = join(agent.isolatedSpace!, 'cart.ts');
  expect(guard('Write', { file_path: inZone })).toMatchObject({
    decision: 'deny',
    reason: expect.stringContaining('expiry'),
  });
  expect(guard('Write', { file_path: inZone }, agent.id)).toBeUndefined();
  expect(guard('Write', { file_path: inZone }, other.id)?.decision).toBe('deny');
  expect(guard('Write', { file_path: join(repo, 'README.md') })).toBeUndefined();
});

test("a closed agent's zone is writable again, a symlink into an open one is denied", () => {
  const { carnet, session, repo } = serverSession();
  const { agent } = carnet.agents.create(session, {
    name: 'expiry',
    task: 't',
    kind: 'implement',
    cold: true,
    mission: 'm',
  });
  const guard = (file: string) =>
    guardServerCall(carnet, {
      session,
      tool: 'Write',
      input: { file_path: file },
      cwd: repo,
      access: 'main',
      fenced: true,
    });
  const link = join(dirname(agent.isolatedSpace!), 'link-to-expiry');
  symlinkSync(agent.isolatedSpace!, link);
  const inside = join(agent.isolatedSpace!, 'cart.ts');
  expect(guard(inside)?.decision).toBe('deny');
  expect(guard(join(link, 'cart.ts'))?.decision).toBe('deny');
  carnet.agents.drop(session, 'expiry');
  expect(guard(inside)).toBeUndefined();
});
