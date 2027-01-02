import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { createWorkspace, openWorkspaceCarnet, prepareServerNew } from '../src/index.ts';
import type { Agent } from '@rucher/carnet';
import { worktreeAtBase } from '../src/code/agent-worktree.ts';
import { WORKSPACE_PROVIDER } from '../src/domains.ts';
import { tempDirectory } from './helpers.ts';

const AT_BASE = 'the worktree is on its base commit: nothing to reset';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    stdio: 'ignore',
  });
}

test('the brief says there is nothing to reset only while the worktree is on its base', () => {
  const root = tempDirectory('brief-base-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CLAUDE_CODE_TMPDIR: join(root, 'claude-tmp'),
  };
  const repo = join(root, 'shop');
  mkdirSync(repo);
  git(repo, 'init', '-q');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'first');
  const carnet = openWorkspaceCarnet(createWorkspace('shop', { env, repos: [repo] }), { env });
  const { session } = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  const { agent } = carnet.agents.create(session.id, {
    name: 'expiry',
    task: 'Make carts expire',
    kind: 'implement',
  });
  const workplace = () =>
    carnet.brief(session.id, 'expiry').parts.find((part) => part.type === 'workplace')?.text;

  expect(workplace()).toContain(AT_BASE);
  git(agent.isolatedSpace!, 'commit', '-q', '--allow-empty', '-m', 'elsewhere');
  expect(workplace()).not.toContain(AT_BASE);
});

test('a base given as a branch is kept as the commit it named', () => {
  const root = tempDirectory('brief-base-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CLAUDE_CODE_TMPDIR: join(root, 'claude-tmp'),
  };
  const repo = join(root, 'shop');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'first');
  const carnet = openWorkspaceCarnet(createWorkspace('shop', { env, repos: [repo] }), { env });
  const { session } = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  const { agent } = carnet.agents.create(session.id, {
    name: 'check',
    task: 'Check carts',
    kind: 'verify',
    mission: 'Check carts',
    baseCommit: 'main',
  });
  expect(agent.providerData?.baseCommit).toMatch(/^[0-9a-f]{40}$/);
});

test('a folder of an agent with several worktrees is named by its repo', () => {
  const root = tempDirectory('brief-base-');
  const [api, web] = ['shop-api', 'shop-web'].map((name) => {
    const repo = join(root, name);
    mkdirSync(repo);
    git(repo, 'init', '-q');
    return repo;
  }) as [string, string];
  const agent = { isolatedSpace: api, providerData: { spaces: [{ path: web }] } };
  const path = (folder: string) =>
    WORKSPACE_PROVIDER.pathInSpace(agent as unknown as Agent, folder);
  expect(path(api)).toBe('shop-api');
  expect(path(join(web, 'src'))).toBe(join('shop-web', 'src'));
});

test.each(['HEAD', '@', 'HEAD~0', '@{0}', 'HEAD^0'])(
  'a base recorded as `%s` is never on its base',
  (baseCommit) => {
    const repo = tempDirectory('brief-base-');
    git(repo, 'init', '-q');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'first');
    const agent = { isolatedSpace: repo, providerData: { baseCommit } };
    expect(worktreeAtBase(agent as unknown as Parameters<typeof worktreeAtBase>[0])).toBe(false);
  },
);
