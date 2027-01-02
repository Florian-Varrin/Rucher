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

// A job delivering to `branch`, with the folder made for it.
function destination(carnet: Carnet, api: string, workspace: Workspace, branch: string) {
  const job = carnet.jobs.open(SESSION, branch).id;
  const starts = { [api]: git(api, 'rev-parse', 'HEAD').trim() };
  carnet.jobs.update(SESSION, job, { destination: { name: branch, starts } });
  git(api, 'branch', branch);
  const leaf = `api-${branch.replaceAll('/', '-')}-ab12`;
  const folder = join(workspace.runDirectory, 'worktrees', 'branches', leaf);
  git(api, 'worktree', 'add', '-q', folder, branch);
  return { job, folder };
}

// A job closes with its last agent.
function end(carnet: Carnet, job: number): void {
  const name = `lead${job}`;
  carnet.agents.start(SESSION, { name, task: 't', kind: 'research', job });
  carnet.agents.drop(SESSION, name, 'done');
}

test('a destination folder goes once no open job aims at its branch, and the branch stays', () => {
  const { env, api, workspace, carnet } = setup();
  const { job, folder } = destination(carnet, api, workspace, 'feature/cart');
  writeFileSync(join(folder, 'b.txt'), 'b\n');
  git(folder, 'add', 'b.txt');
  git(folder, 'commit', '-q', '-m', 'b');
  const head = git(folder, 'rev-parse', 'HEAD');
  const what = `the folder ${folder} of feature/cart`;
  expect(clean(carnet, env, { force: true })).toBe(
    `kept ${what}: an open job delivers to its branch\n`,
  );
  end(carnet, job);
  expect(clean(carnet, env, { dryRun: true })).toBe(`would remove ${what}, the branch stays\n`);
  expect(existsSync(folder)).toBe(true);
  expect(clean(carnet, env)).toBe(`removed ${what}, the branch stays\n`);
  expect(existsSync(folder)).toBe(false);
  expect(git(api, 'rev-parse', 'feature/cart')).toBe(head);
  expect(clean(carnet, env, { force: true })).toBe('');
  expect(branches(api)).toContain('feature/cart');
});

test('an archived session no longer holds a destination folder', () => {
  const { env, api, workspace, carnet } = setup();
  const { folder } = destination(carnet, api, workspace, 'feature/cart');
  carnet.sessions.drop(SESSION);
  expect(clean(carnet, env)).toContain(`removed the folder ${folder}`);
});

test('a destination folder with work, an apply or a lock is kept, --force or not', () => {
  const { env, api, workspace, carnet } = setup();
  const untracked = destination(carnet, api, workspace, 'untracked');
  const changed = destination(carnet, api, workspace, 'changed');
  const locked = destination(carnet, api, workspace, 'locked');
  const held = destination(carnet, api, workspace, 'held');
  const queued = destination(carnet, api, workspace, 'queued');
  const applied = destination(carnet, api, workspace, 'applied');
  const detached = destination(carnet, api, workspace, 'detached');
  writeFileSync(join(untracked.folder, 'new.txt'), 'new\n');
  writeFileSync(join(changed.folder, 'a.txt'), 'two\n');
  git(api, 'worktree', 'lock', locked.folder);
  carnet.applies.lock({ repos: [held.folder], operation: 'unapply' });
  git(detached.folder, 'checkout', '-q', '--detach');
  const merging = destination(carnet, api, workspace, 'merging');
  const side = git(api, 'commit-tree', '-p', 'main', '-m', 'side', 'main^{tree}').trim();
  git(merging.folder, 'commit', '-q', '--allow-empty', '-m', 'ours');
  git(merging.folder, 'merge', '--no-commit', '-q', '-s', 'ours', side);
  start(carnet, 'one', join(workspace.runDirectory, 'worktrees', 'main', 'one-ab12'));
  start(carnet, 'two', join(workspace.runDirectory, 'worktrees', 'main', 'two-ab12'));
  const enqueue = (name: string, repo: string) =>
    carnet.applies.enqueue([{ agentId: carnet.agents.get(SESSION, name)!.id, repos: [repo] }])[0]!;
  enqueue('one', queued.folder);
  const { id } = enqueue('two', applied.folder);
  carnet.applies.lock({ repos: [applied.folder], operation: 'apply', applyId: id });
  carnet.applies.move(id, 'applied');
  for (const { job } of [untracked, changed, locked, held, queued, applied, detached, merging]) {
    end(carnet, job);
  }
  const output = clean(carnet, env, { force: true });
  const kept = (folder: string, branch: string, reason: string) =>
    expect(output).toContain(`kept the folder ${folder}${branch}: ${reason}\n`);
  kept(untracked.folder, ' of untracked', 'uncommitted changes');
  kept(changed.folder, ' of changed', 'uncommitted changes');
  kept(locked.folder, ' of locked', 'locked');
  kept(held.folder, ' of held', 'an apply holds its lock');
  kept(queued.folder, ' of queued', 'an apply waits there');
  kept(applied.folder, ' of applied', 'applied changes not committed there');
  kept(detached.folder, '', 'no branch checked out');
  kept(merging.folder, ' of merging', 'a merge, cherry-pick or revert under way');
  expect(output).not.toContain('removed');
});

test('a destination named like an agent branch, or in a session named branches, is kept', () => {
  const { env, api, workspace, carnet } = setup();
  const aimed = destination(carnet, api, workspace, 'rucher/main/cart');
  const alone = destination(carnet, api, workspace, 'rucher/branches/total');
  git(api, 'worktree', 'remove', alone.folder);
  const agent = worktree(api, workspace, 'fix-ab12', 'branches');
  start(carnet, 'fix', agent);
  end(carnet, aimed.job);
  end(carnet, alone.job);
  expect(clean(carnet, env, { force: true })).toBe(
    `removed the folder ${aimed.folder} of rucher/main/cart, the branch stays\n`,
  );
  committed(carnet, 'fix');
  expect(clean(carnet, env)).toBe(`removed rucher/branches/fix-ab12 and its worktree ${agent}\n`);
  expect(branches(api)).toEqual(['main', 'rucher/branches/total', 'rucher/main/cart']);
});

test('a folder of the destination made by the user is not touched', () => {
  const { env, api, carnet } = setup();
  const own = join(tempDirectory('scratch-'), 'cart');
  git(api, 'worktree', 'add', '-q', '-b', 'feature/cart', own);
  const job = carnet.jobs.open(SESSION, 'cart').id;
  carnet.jobs.update(SESSION, job, { destination: { name: 'feature/cart', starts: {} } });
  end(carnet, job);
  expect(clean(carnet, env, { force: true })).toBe('');
  expect(existsSync(own)).toBe(true);
});

test('the lock a killed clean left goes, and a clean leaves none of its own', () => {
  const { env, api, workspace, carnet } = setup();
  const { job, folder } = destination(carnet, api, workspace, 'feature/cart');
  end(carnet, job);
  writeFileSync(join(folder, 'new.txt'), 'new\n');
  clean(carnet, env);
  expect(carnet.applies.locks()).toEqual([]);
  rmSync(join(folder, 'new.txt'));
  const holder = { processId: process.pid, start: 'another process' };
  carnet.applies.lock({ repos: [folder], operation: 'unapply', holder });
  expect(clean(carnet, env)).toContain(`removed the folder ${folder}`);
  expect(carnet.applies.locks()).toEqual([]);
});

test('an agent of a session named branches keeps its worktree on whatever branch', () => {
  const { env, api, workspace, carnet } = setup();
  const switched = worktree(api, workspace, 'fix-ab12', 'branches');
  const aimed = worktree(api, workspace, 'feat-cd34', 'branches');
  start(carnet, 'fix', switched);
  start(carnet, 'feat', aimed);
  git(switched, 'checkout', '-q', '-b', 'feature/x');
  const job = carnet.jobs.open(SESSION, 'total').id;
  const name = 'rucher/branches/feat-cd34';
  carnet.jobs.update(SESSION, job, { destination: { name, starts: {} } });
  end(carnet, job);
  expect(clean(carnet, env, { force: true })).toBe('');
  expect(existsSync(switched)).toBe(true);
  expect(existsSync(aimed)).toBe(true);
});
