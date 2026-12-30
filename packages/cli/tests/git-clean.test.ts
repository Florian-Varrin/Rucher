import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type Carnet,
  createWorkspace,
  gitCleanup,
  stepText,
  loadWorkspace,
  openWorkspaceCarnet,
  type Workspace,
} from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import { sessionsClean, sessionsMerge, sessionsRename } from '../src/commands/sessions.ts';
import { workspaceMerge, workspaceRename } from '../src/commands/ws.ts';
import { makeIo, SESSION, tempDirectory } from './helpers.ts';

const OTHER = '9b3c7a52-1f4e-4d6a-8c2b-7e5f0a9d1c33';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
  });
}

function setup(name = 'shop') {
  const env = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_CONFIG_DIR: tempDirectory('claude-') };
  const api = tempDirectory('shop-api-');
  git(api, 'init', '-q', '-b', 'main');
  writeFileSync(join(api, 'a.txt'), 'one\n');
  git(api, 'add', 'a.txt');
  git(api, 'commit', '-q', '-m', 'init');
  const workspace = createWorkspace(name, { env, repos: [api] });
  const carnet = openWorkspaceCarnet(workspace, { env });
  carnet.sessions.upsertFromHook({
    session_id: SESSION,
    cwd: workspace.runDirectory,
    source: 'startup',
  });
  return { env, api, workspace, carnet };
}

function worktree(api: string, workspace: Workspace, leaf: string, label = 'main'): string {
  const path = join(workspace.runDirectory, 'worktrees', label, leaf);
  git(api, 'worktree', 'add', '-q', '-b', `rucher/${label}/${leaf}`, path);
  return path;
}

function start(carnet: Carnet, name: string, path: string, session = SESSION): void {
  carnet.agents.start(session, { name, task: 't', kind: 'implement', isolatedSpace: path });
}

// Committed and closed with its worktree left behind, as a release that could not run leaves it.
function committed(carnet: Carnet, name: string, session = SESSION): void {
  carnet.events.log(session, { type: 'committed', agent: name, commit: 'abc1234' });
  carnet.agents.drop(session, name, 'committed abc1234');
}

function branches(api: string): string[] {
  return git(api, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/')
    .split('\n')
    .filter(Boolean);
}

function clean(carnet: Carnet, env: NodeJS.ProcessEnv, options = {}): string {
  const lines: string[] = [];
  gitCleanup(carnet, (line) => lines.push(`${line}\n`), options);
  return lines.join('');
}

test('a committed agent loses its worktree and branch; an open one keeps them, silently', () => {
  const { env, api, workspace, carnet } = setup();
  const done = worktree(api, workspace, 'fix-ab12');
  const busy = worktree(api, workspace, 'feat-cd34');
  start(carnet, 'fix', done);
  start(carnet, 'feat', busy);
  committed(carnet, 'fix');
  const output = clean(carnet, env);
  expect(output).toBe(`removed rucher/main/fix-ab12 and its worktree ${done}\n`);
  expect(existsSync(done)).toBe(false);
  expect(existsSync(busy)).toBe(true);
  expect(branches(api)).toEqual(['main', 'rucher/main/feat-cd34']);
});

test('the committed step removes the worktree, with its uncommitted work, and its merged branch', () => {
  const { api, workspace, carnet } = setup();
  const done = worktree(api, workspace, 'fix-ab12');
  const busy = worktree(api, workspace, 'feat-cd34');
  start(carnet, 'fix', done);
  start(carnet, 'feat', busy);
  writeFileSync(join(done, 'a.txt'), 'two\n');
  const result = carnet.agents.step(SESSION, { name: 'fix', step: 'committed', commit: 'abc' });
  expect(stepText(result)).toBe('✅ fix committed abc, closed, worktree and branch removed');
  expect(existsSync(done)).toBe(false);
  expect(existsSync(busy)).toBe(true);
  expect(branches(api)).toEqual(['main', 'rucher/main/feat-cd34']);
});

test('the committed step keeps a branch with commits of its own, and an own branch whole', () => {
  const { api, workspace, carnet } = setup();
  const ahead = worktree(api, workspace, 'fix-ab12');
  const own = worktree(api, workspace, 'feat-cd34');
  start(carnet, 'fix', ahead);
  carnet.agents.create(SESSION, {
    name: 'feat',
    task: 't',
    kind: 'implement',
    isolated: own,
    deliver: { level: 'commit', target: 'own' },
  });
  writeFileSync(join(ahead, 'b.txt'), 'b\n');
  git(ahead, 'add', 'b.txt');
  git(ahead, 'commit', '-q', '-m', 'b');
  const result = carnet.agents.step(SESSION, { name: 'fix', step: 'committed', commit: 'abc' });
  expect(stepText(result)).toBe(
    '✅ fix committed abc, closed, worktree removed, branch rucher/main/fix-ab12 kept: not merged',
  );
  expect(existsSync(ahead)).toBe(false);
  const kept = carnet.agents.step(SESSION, { name: 'feat', step: 'committed', commit: 'def' });
  expect(stepText(kept)).toBe('✅ feat committed def, closed');
  expect(existsSync(own)).toBe(true);
  expect(branches(api)).toEqual(['main', 'rucher/main/feat-cd34', 'rucher/main/fix-ab12']);
});

test('closed without committed or dirty is kept unless --force', () => {
  const { env, api, workspace, carnet } = setup();
  const dropped = worktree(api, workspace, 'fix-ab12');
  const dirty = worktree(api, workspace, 'feat-cd34');
  start(carnet, 'fix', dropped);
  start(carnet, 'feat', dirty);
  carnet.agents.step(SESSION, { name: 'fix', step: 'dropped', note: 'abandoned' });
  committed(carnet, 'feat');
  writeFileSync(join(dirty, 'a.txt'), 'two\n');
  const output = clean(carnet, env);
  expect(output).toContain(
    `kept rucher/main/fix-ab12 and its worktree ${dropped}: fix closed without committed (--force removes it)`,
  );
  expect(output).toContain(
    `kept rucher/main/feat-cd34 and its worktree ${dirty}: uncommitted changes`,
  );
  expect(branches(api)).toHaveLength(3);
  const forced = clean(carnet, env, { force: true });
  expect(forced).toContain('removed rucher/main/fix-ab12');
  expect(forced).toContain('removed rucher/main/feat-cd34');
  expect(existsSync(dirty)).toBe(false);
  expect(branches(api)).toEqual(['main']);
});

test('a branch committed by its own agent stays until a PR holds it', () => {
  const { env, api, workspace, carnet } = setup();
  const own = worktree(api, workspace, 'fix-ab12');
  const shipped = worktree(api, workspace, 'feat-cd34');
  carnet.agents.create(SESSION, {
    name: 'fix',
    task: 't',
    kind: 'implement',
    isolated: own,
    deliver: { level: 'commit', target: 'own' },
  });
  carnet.agents.create(SESSION, {
    name: 'feat',
    task: 't',
    kind: 'implement',
    isolated: shipped,
    deliver: { level: 'pr', target: 'own' },
  });
  carnet.agents.step(SESSION, { name: 'fix', step: 'committed', commit: 'abc1234' });
  carnet.agents.step(SESSION, { name: 'feat', step: 'committed', commit: 'abc1234' });
  carnet.agents.step(SESSION, { name: 'feat', step: 'pushed' });
  carnet.agents.step(SESSION, { name: 'feat', step: 'pr', link: 'https://example.test/pr/1' });
  const output = clean(carnet, env);
  expect(output).toContain(
    `kept rucher/main/fix-ab12 and its worktree ${own}: fix committed on its own branch, no PR (push it and open its PR first)`,
  );
  expect(output).toContain('removed rucher/main/feat-cd34');
  expect(clean(carnet, env, { force: true })).toContain('kept rucher/main/fix-ab12');
  git(api, 'worktree', 'remove', '--force', own);
  git(api, 'branch', '-m', 'rucher/main/fix-ab12', 'rucher/elsewhere/fix-ef56');
  expect(clean(carnet, env, { force: true })).toContain(
    'kept rucher/elsewhere/fix-ef56: fix committed on its own branch, no PR',
  );
  expect(branches(api)).toEqual(['main', 'rucher/elsewhere/fix-ef56']);
});

test('a branch or worktree with no agent row goes, even when its folder or worktree is gone', () => {
  const { env, api, workspace, carnet } = setup();
  const orphan = worktree(api, workspace, 'old-ab12', 'gone');
  const missing = worktree(api, workspace, 'lost-cd34', 'gone');
  const alone = worktree(api, workspace, 'solo-ef56', 'gone');
  rmSync(missing, { recursive: true, force: true });
  git(api, 'worktree', 'remove', alone);
  const output = clean(carnet, env);
  expect(output).toContain(`removed rucher/gone/old-ab12 and its worktree ${orphan}`);
  expect(output).toContain('removed rucher/gone/lost-cd34 and its worktree');
  expect(output).toContain('removed rucher/gone/solo-ef56\n');
  expect(branches(api)).toEqual(['main']);
  expect(git(api, 'worktree', 'list')).not.toContain('lost-cd34');
});

test('a branch left after its worktree pairs through the leaf of the stored path', () => {
  const { env, api, workspace, carnet } = setup();
  const done = worktree(api, workspace, 'fix-ab12');
  const open = worktree(api, workspace, 'feat-cd34');
  start(carnet, 'fix', done);
  start(carnet, 'feat', open);
  git(api, 'worktree', 'remove', done);
  git(api, 'worktree', 'remove', open);
  expect(clean(carnet, env)).toBe('');
  committed(carnet, 'fix');
  expect(clean(carnet, env)).toBe('removed rucher/main/fix-ab12\n');
  expect(branches(api)).toEqual(['main', 'rucher/main/feat-cd34']);
});

test('nothing outside the prefix or the run directory is touched', () => {
  const { env, api, workspace, carnet } = setup();
  const unprefixed = join(workspace.runDirectory, 'worktrees', 'fix');
  git(api, 'worktree', 'add', '-q', '-b', 'fix', unprefixed);
  const outside = join(tempDirectory('scratch-'), 'feat-cd34');
  git(api, 'worktree', 'add', '-q', '-b', 'rucher/main/feat-cd34', outside);
  git(api, 'branch', 'rucher/main/other-ef56');
  git(api, 'checkout', '-q', 'rucher/main/other-ef56');
  expect(clean(carnet, env, { force: true })).toBe('');
  expect(branches(api)).toEqual(['fix', 'main', 'rucher/main/feat-cd34', 'rucher/main/other-ef56']);
  expect(existsSync(unprefixed)).toBe(true);
  expect(existsSync(outside)).toBe(true);
});

test('--dry-run lists without removing', () => {
  const { env, api, workspace, carnet } = setup();
  const done = worktree(api, workspace, 'fix-ab12');
  start(carnet, 'fix', done);
  committed(carnet, 'fix');
  expect(clean(carnet, env, { dryRun: true })).toBe(
    `would remove rucher/main/fix-ab12 and its worktree ${done}\n`,
  );
  expect(existsSync(done)).toBe(true);
  expect(branches(api)).toContain('rucher/main/fix-ab12');
});

test('sessions clean cleans git after archiving, even with no aged session', () => {
  const { env, api, workspace, carnet } = setup();
  const done = worktree(api, workspace, 'fix-ab12');
  start(carnet, 'fix', done);
  committed(carnet, 'fix');
  const io = makeIo({ env });
  sessionsClean(carnet, io, { isAlive: () => true });
  expect(io.output.join('')).toBe(
    `no session reached the archive age\nremoved rucher/main/fix-ab12 and its worktree ${done}\n`,
  );
});

test('a renamed or merged session keeps its branch names, and clean still pairs them', () => {
  const { env, api, workspace, carnet } = setup();
  carnet.sessions.upsertFromHook({
    session_id: OTHER,
    cwd: workspace.runDirectory,
    source: 'startup',
  });
  const first = worktree(api, workspace, 'fix-ab12', 'one');
  const second = worktree(api, workspace, 'feat-cd34', 'two');
  start(carnet, 'fix', first);
  start(carnet, 'feat', second, OTHER);
  const io = makeIo({ env });
  sessionsRename(carnet, SESSION, 'renamed', io);
  sessionsMerge(carnet, OTHER, 'renamed', io);
  expect(git(first, 'branch', '--show-current').trim()).toBe('rucher/one/fix-ab12');
  expect(git(second, 'branch', '--show-current').trim()).toBe('rucher/two/feat-cd34');
  expect(clean(carnet, env)).toBe('');
  committed(carnet, 'fix');
  committed(carnet, 'feat');
  expect(clean(carnet, env)).toContain('removed rucher/two/feat-cd34');
  expect(branches(api)).toEqual(['main']);
});

test('a worktree under the run directory still works after ws rename, and clean pairs it', () => {
  const { env, api, workspace, carnet } = setup();
  const before = worktree(api, workspace, 'fix-ab12');
  start(carnet, 'fix', before);
  carnet.close();
  expect(workspaceRename('shop', 'store', makeIo({ env }), { isAlive: () => false })).toBe(0);
  const store = loadWorkspace('store', env);
  const after = join(store.runDirectory, 'worktrees', 'main', 'fix-ab12');
  expect(existsSync(before)).toBe(false);
  expect(git(after, 'status', '--porcelain')).toBe('');
  expect(git(after, 'branch', '--show-current').trim()).toBe('rucher/main/fix-ab12');
  const renamed = openWorkspaceCarnet(store, { env });
  expect(renamed.agents.list(SESSION)[0]?.isolatedSpace).toBe(after);
  expect(clean(renamed, env)).toBe('');
  committed(renamed, 'fix');
  expect(clean(renamed, env)).toBe(`removed rucher/main/fix-ab12 and its worktree ${after}\n`);
  renamed.close();
});

test('a worktree under the run directory still works after ws merge, and clean pairs it', async () => {
  const { env, api, workspace, carnet } = setup();
  const before = worktree(api, workspace, 'fix-ab12');
  start(carnet, 'fix', before);
  carnet.close();
  const store = createWorkspace('store', { env });
  mkdirSync(join(store.runDirectory, 'worktrees', 'main'), { recursive: true });
  expect(
    await workspaceMerge('shop', 'store', makeIo({ env }), {
      yes: true,
      isAlive: () => false,
      openEditor: () => 0,
    }),
  ).toBe(0);
  const after = join(loadWorkspace('store', env).runDirectory, 'worktrees', 'main', 'fix-ab12');
  expect(git(after, 'branch', '--show-current').trim()).toBe('rucher/main/fix-ab12');
  const merged = openWorkspaceCarnet(loadWorkspace('store', env), { env });
  expect(clean(merged, env)).toBe('');
  committed(merged, 'fix');
  expect(clean(merged, env)).toBe(`removed rucher/main/fix-ab12 and its worktree ${after}\n`);
  merged.close();
});
