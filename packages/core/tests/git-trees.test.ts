import { findGitTrees } from '@rucher/system';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  createWorkspace,
  loadWorkspace,
  mergeWorkspaces,
  openWorkspaceCarnet,
  planWorkspaceMerge,
  planWorkspaceRename,
  renameWorkspace,
} from '../src/index.ts';
import { tempDirectory } from './helpers.ts';

const notAlive = () => false;
const FROM_SESSION = '33333333-3333-4333-8333-333333333333';
const INTO_SESSION = '44444444-4444-4444-8444-444444444444';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function homes() {
  const root = tempDirectory('git-trees-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    HOME: join(root, 'home'),
  };
  mkdirSync(env.CLAUDE_CONFIG_DIR!, { recursive: true });
  return { root, env };
}

function repo(root: string, name: string): string {
  const path = join(root, name);
  mkdirSync(path);
  git(path, 'init', '-q', '-b', 'main');
  writeFileSync(join(path, 'a.txt'), 'one\n');
  git(path, 'add', 'a.txt');
  git(path, 'commit', '-q', '-m', 'init');
  return path;
}

// A live worktree with an uncommitted change, held by an open implement agent.
function worktree(runDirectory: string, repoPath: string, name: string, branch = name): string {
  const path = join(runDirectory, 'worktrees', name);
  mkdirSync(join(runDirectory, 'worktrees'), { recursive: true });
  git(repoPath, 'worktree', 'add', '-q', '-b', branch, path);
  writeFileSync(join(path, 'a.txt'), 'changed\n');
  return path;
}

function workspaceWithTree(
  env: NodeJS.ProcessEnv,
  name: string,
  session: string,
  repoPath: string,
) {
  const workspace = createWorkspace(name, { env, repos: [repoPath] });
  const tree = worktree(workspace.runDirectory, repoPath, 'fix', `${name}-fix`);
  const carnet = openWorkspaceCarnet(workspace, { env });
  carnet.sessions.upsertFromHook({
    session_id: session,
    cwd: workspace.runDirectory,
    source: 'startup',
  });
  carnet.sessions.rename(session, `${name}-main`);
  carnet.agents.start(session, { name: 'fix', task: 't', kind: 'implement', isolatedSpace: tree });
  carnet.close();
  return { workspace, tree };
}

function registered(repoPath: string): string[] {
  return git(repoPath, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
}

function agentWorktree(env: NodeJS.ProcessEnv, workspace: string, session: string): string | null {
  const carnet = openWorkspaceCarnet(loadWorkspace(workspace, env), { env });
  try {
    return carnet.agents.get(session, 'fix')?.isolatedSpace ?? null;
  } finally {
    carnet.close();
  }
}

test('a run directory lists worktrees, orphans and clones as whole trees', () => {
  const { root } = homes();
  const api = repo(root, 'api');
  const run = join(root, 'run');
  const live = worktree(run, api, 'live');
  const gone = worktree(run, api, 'gone');
  rmSync(join(api, '.git', 'worktrees', 'gone'), { recursive: true });
  const clone = join(run, 'nested', 'copy');
  mkdirSync(join(run, 'nested'));
  git(root, 'clone', '-q', api, clone);
  expect(findGitTrees(run)).toEqual([
    { path: clone, kind: 'clone' },
    { path: gone, kind: 'orphan' },
    { path: live, kind: 'worktree', repo: api },
  ]);
});

test('ws merge moves a held worktree whole, keeps its changes and repairs its link', () => {
  const { root, env } = homes();
  const api = repo(root, 'api');
  const { tree } = workspaceWithTree(env, 'shop', FROM_SESSION, api);
  const store = createWorkspace('store', { env, repos: [api] });
  const carnet = openWorkspaceCarnet(store, { env });
  const plan = planWorkspaceMerge(carnet.db, 'shop', 'store', { env, isAlive: notAlive });
  const target = join(store.runDirectory, 'worktrees', 'fix');
  expect(plan.trees).toEqual([
    {
      path: tree,
      to: target,
      kind: 'worktree',
      repo: api,
      holders: [{ session: FROM_SESSION, name: 'fix' }],
    },
  ]);
  expect(plan.files.some((move) => move.from.startsWith(tree))).toBe(false);
  mergeWorkspaces(carnet.db, 'shop', 'store', { env, isAlive: notAlive });
  carnet.close();
  expect(readFileSync(join(target, 'a.txt'), 'utf8')).toBe('changed\n');
  expect(git(target, 'status', '--porcelain')).toContain('a.txt');
  expect(registered(api)).toContain(target);
  expect(agentWorktree(env, 'store', FROM_SESSION)).toBe(target);
});

test('a worktree name taken in the kept workspace gets the merged workspace prefix', () => {
  const { root, env } = homes();
  const api = repo(root, 'api');
  workspaceWithTree(env, 'shop', FROM_SESSION, api);
  workspaceWithTree(env, 'store', INTO_SESSION, api);
  const store = loadWorkspace('store', env);
  const carnet = openWorkspaceCarnet(store, { env });
  mergeWorkspaces(carnet.db, 'shop', 'store', { env, isAlive: notAlive });
  carnet.close();
  const renamed = join(store.runDirectory, 'worktrees', 'shop-fix');
  expect(registered(api)).toEqual(
    expect.arrayContaining([join(store.runDirectory, 'worktrees', 'fix'), renamed]),
  );
  expect(agentWorktree(env, 'store', FROM_SESSION)).toBe(renamed);
  expect(agentWorktree(env, 'store', INTO_SESSION)).toBe(
    join(store.runDirectory, 'worktrees', 'fix'),
  );
});

test('ws rename repairs the worktrees inside the run directory and rewrites their agents', () => {
  const { root, env } = homes();
  const api = repo(root, 'api');
  const { workspace, tree } = workspaceWithTree(env, 'shop', FROM_SESSION, api);
  const carnet = openWorkspaceCarnet(workspace, { env });
  expect(planWorkspaceRename(carnet.db, 'shop', 'store', { env, isAlive: notAlive }).trees).toEqual(
    [
      expect.objectContaining({
        path: tree,
        kind: 'worktree',
        holders: [{ session: FROM_SESSION, name: 'fix' }],
      }),
    ],
  );
  renameWorkspace(carnet.db, 'shop', 'store', { env, isAlive: notAlive });
  carnet.close();
  const moved = join(loadWorkspace('store', env).runDirectory, 'worktrees', 'fix');
  expect(registered(api)).toContain(moved);
  expect(git(moved, 'status', '--porcelain')).toContain('a.txt');
  expect(agentWorktree(env, 'store', FROM_SESSION)).toBe(moved);
});

test('a failure after the worktree moved puts it back, still linked', () => {
  const { root, env } = homes();
  const api = repo(root, 'api');
  const { tree } = workspaceWithTree(env, 'shop', FROM_SESSION, api);
  const store = createWorkspace('store', { env, repos: [api] });
  // A taken file path makes the move of the plain files fail after the tree moved.
  writeFileSync(join(loadWorkspace('shop', env).runDirectory, 'notes.txt'), 'x\n');
  mkdirSync(join(store.runDirectory, 'notes.txt'), { recursive: true });
  mkdirSync(join(store.runDirectory, `merged-shop`, 'notes.txt'), { recursive: true });
  const carnet = openWorkspaceCarnet(store, { env });
  expect(() => mergeWorkspaces(carnet.db, 'shop', 'store', { env, isAlive: notAlive })).toThrow();
  carnet.close();
  expect(existsSync(join(tree, 'a.txt'))).toBe(true);
  expect(registered(api)).toContain(tree);
  expect(agentWorktree(env, 'shop', FROM_SESSION)).toBe(tree);
});

test('an orphan worktree moves as is, never repaired', () => {
  const { root, env } = homes();
  const api = repo(root, 'api');
  const { tree } = workspaceWithTree(env, 'shop', FROM_SESSION, api);
  renameSync(join(api, '.git', 'worktrees', 'fix'), join(root, 'admin-away'));
  const store = createWorkspace('store', { env, repos: [api] });
  const carnet = openWorkspaceCarnet(store, { env });
  const result = mergeWorkspaces(carnet.db, 'shop', 'store', { env, isAlive: notAlive });
  carnet.close();
  expect(result.trees).toEqual([expect.objectContaining({ path: tree, kind: 'orphan' })]);
  expect(existsSync(join(store.runDirectory, 'worktrees', 'fix', '.git'))).toBe(true);
});
