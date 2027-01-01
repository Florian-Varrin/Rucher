import { deliverOf } from '@rucher/carnet';
import type { DestinationInput } from '@rucher/protocol';
import { worktreesDirectory } from '@rucher/system';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import type { CreateAgentInput } from '../src/actions/launch.ts';
import type { Workspace } from '../src/workspace/workspace.ts';
import { startInSpace } from '../src/actions/launch.ts';
import { destinationFolder, destinationOf, destinationTouches } from '../src/code/destination.ts';
import { gitCleanup } from '../src/code/git-clean.ts';
import { type Fixture, git, makeFixture, put, read, SESSION, status } from './apply-fixture.ts';
import { builtInDef, tempDirectory } from './helpers.ts';

const open: Fixture[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const fixture of open.splice(0)) fixture.dispose();
});

function fixture(repos = ['api'], served = true) {
  const f = makeFixture(repos, undefined, served);
  open.push(f);
  const carnet = f.store.workspace('shop');
  const launch = (name: string, input: Partial<CreateAgentInput> = {}) =>
    carnet.agents.create(SESSION, {
      name,
      task: `${name} task`,
      kind: 'implement',
      cold: true,
      mission: 'm',
      ...input,
    }).agent;
  const jobOf = (name: string) =>
    carnet.jobs.require(SESSION, carnet.agents.get(SESSION, name)!.job!);
  const branches = (repo = f.repo) =>
    git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')
      .split('\n')
      .filter(Boolean);
  const folders = (repo = f.repo) =>
    git(repo, 'worktree', 'list', '--porcelain')
      .split('\n')
      .filter((line) => line.startsWith('worktree '))
      .map((line) => line.slice('worktree '.length));
  const folderOf = (branch: string, repo = f.repo) => {
    const blocks = git(repo, 'worktree', 'list', '--porcelain').split('\n\n');
    const block = blocks.find((one) => one.split('\n').includes(`branch refs/heads/${branch}`));
    return block?.split('\n')[0]!.slice('worktree '.length);
  };
  const head = (folder: string, ref = 'HEAD') => git(folder, 'rev-parse', ref).trim();
  return { ...f, carnet, launch, jobOf, branches, folders, folderOf, head };
}

const NEW: DestinationInput = { name: 'feature/cart', from: 'main' };

// `base` is the branch `from` is taken from, one commit ahead of the main checkout's.
function ahead(repo: string, name: string): string {
  git(repo, 'checkout', '-q', '-b', name);
  put(repo, 'config.txt', 'config\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'config');
  const commit = git(repo, 'rev-parse', 'HEAD').trim();
  git(repo, 'checkout', '-q', 'main');
  return commit;
}

test('a new destination gets its branch, its folder and agents that start from it', () => {
  const f = fixture();
  const start = ahead(f.repo, 'config');
  git(f.repo, 'config', 'branch.autoSetupMerge', 'always');
  const agent = f.launch('one', { destination: { name: 'feature/cart', from: 'config' } });

  const folder = f.folderOf('feature/cart')!;
  expect(folder).toBe(realpathSync(folder));
  expect(
    folder.startsWith(
      join(worktreesDirectory(f.carnet.workspace!), 'branches', 'api-feature-cart-'),
    ),
  ).toBe(true);
  expect(f.head(f.repo, 'feature/cart')).toBe(start);
  expect(() => f.head(f.repo, 'feature/cart@{upstream}')).toThrow();
  expect(read(agent.isolatedSpace!, 'config.txt')).toBe('config\n');
  expect(deliverOf(agent)).toEqual({ level: 'apply', target: 'task' });
  expect(f.jobOf('one').destination).toEqual({
    name: 'feature/cart',
    from: 'config',
    starts: { [f.repo]: start },
    made: [f.repo],
  });
  expect(f.head(f.repo, 'main')).not.toBe(start);
  expect(git(f.repo, 'branch', '--show-current').trim()).toBe('main');
  expect(status(f.repo)).toBe('');
});

test('the next agents of the job start from what the folder holds, verify too', () => {
  const f = fixture();
  f.launch('one', { destination: NEW });
  const job = f.jobOf('one').id;
  put(f.folderOf('feature/cart')!, 'applied.txt', 'applied\n');
  put(f.repo, 'mine.txt', 'mine\n');

  const two = f.launch('two', { job });
  const check = f.launch('check', { job, kind: 'verify' });
  for (const agent of [two, check]) {
    expect(read(agent.isolatedSpace!, 'applied.txt')).toBe('applied\n');
    expect(existsSync(join(agent.isolatedSpace!, 'mine.txt'))).toBe(false);
    expect(deliverOf(agent)?.target).toBe('task');
  }
  expect(f.folders()).toHaveLength(5);
});

test('a plan step of the job starts from the destination, main frozen or not', () => {
  const f = fixture();
  const start = ahead(f.repo, 'config');
  f.launch('one', { destination: { name: 'feature/cart', from: 'config' } });
  const job = f.jobOf('one').id;
  const { agent } = startInSpace(f.carnet, SESSION, {
    name: 'step',
    definition: builtInDef('implement'),
    deliver: { level: 'commit', target: 'main' },
    repo: () => undefined,
    agent: { kind: 'implement', task: 't', job, context: 'cold' },
  });
  expect(f.head(agent.isolatedSpace!)).toBe(start);
  expect(deliverOf(agent)).toEqual({ level: 'commit', target: 'task' });
});

test('own stays own, starts from the branch and has it as base', () => {
  const f = fixture();
  const start = ahead(f.repo, 'config');
  const agent = f.launch('one', {
    destination: { name: 'config' },
    deliver: { level: 'pr', target: 'own' },
  });
  expect(f.head(agent.isolatedSpace!)).toBe(start);
  expect(deliverOf(agent)).toEqual({ level: 'pr', target: 'own', base: 'config' });
});

test('an existing name is taken as it is, or only where from says it is', () => {
  const f = fixture();
  const start = ahead(f.repo, 'config');
  const refused = (destination: DestinationInput, said: string) =>
    expect(() => f.launch('no', { destination })).toThrow(said);

  refused({ name: 'config', from: 'main' }, 'is not at main');
  refused({ name: 'unknown' }, 'give the destination from');
  refused({ name: 'unknown', from: 'nowhere' }, 'no commit named nowhere');
  for (const name of ['-x', 'a..b', 'with space', 'HEAD']) {
    refused({ name, from: 'main' }, 'not a branch name git allows');
  }
  expect(f.branches().sort()).toEqual(['config', 'main']);
  expect(f.folders()).toHaveLength(1);

  f.launch('one', { destination: { name: 'config', from: start } });
  expect(f.head(f.folderOf('config')!)).toBe(start);
});

test('what cannot be honoured is refused', () => {
  const f = fixture();
  expect(() => f.launch('a', { deliver: { level: 'commit', target: 'task' } })).toThrow(
    'give the job a destination',
  );
  expect(() =>
    f.launch('b', { destination: NEW, deliver: { level: 'pr', target: 'task' } }),
  ).toThrow('no pull request');
  expect(() => f.launch('c', { destination: NEW, isolated: false })).toThrow('leave isolated out');
  expect(() => f.launch('d', { destination: NEW, isolated: '/wt/d' })).toThrow(
    'leave isolated out',
  );
  expect(f.branches()).toEqual(['main']);

  f.launch('plain');
  expect(() => f.launch('e', { job: f.jobOf('plain').id, destination: NEW })).toThrow(
    'plain already works for the main checkout',
  );
  f.launch('one', { destination: NEW });
  expect(() =>
    f.launch('f', { job: f.jobOf('one').id, destination: { name: 'other', from: 'main' } }),
  ).toThrow('already delivers to feature/cart');
});

test('a terminal session takes no destination', () => {
  const f = fixture(['api'], false);
  expect(() => f.launch('one', { destination: NEW })).toThrow('server session');
  expect(() =>
    f.launch('two', { kind: 'research', destination: NEW, isolated: undefined }),
  ).toThrow('server session');
  expect(() =>
    f.carnet.launchProposals.propose(SESSION, {
      name: 'three',
      task: 't',
      kind: 'implement',
      mission: 'm',
      destination: NEW,
    }),
  ).toThrow('server session');
  expect(f.branches()).toEqual(['main']);
});

test('a job without destination starts as before', () => {
  const f = fixture();
  put(f.repo, 'mine.txt', 'mine\n');
  const agent = f.launch('one');
  expect(read(agent.isolatedSpace!, 'mine.txt')).toBe('mine\n');
  expect(deliverOf(agent)).toEqual({ level: 'apply', target: 'main' });
  expect(f.jobOf('one').destination).toBeNull();
  expect(f.folders()).toHaveLength(2);
});

test('a launch that fails leaves no branch, folder or worktree', () => {
  const f = fixture();
  vi.spyOn(f.carnet.agents, 'startWith').mockImplementation(() => {
    throw new Error('boom');
  });
  expect(() => f.launch('one', { destination: NEW })).toThrow('boom');
  expect(f.branches()).toEqual(['main']);
  expect(f.folders()).toEqual([f.repo]);
  expect(f.carnet.jobs.list(SESSION)).toEqual([]);
});

test('two jobs on one branch share its folder', () => {
  const f = fixture();
  f.launch('one', { destination: NEW, job: 'Cart' });
  f.launch('two', { destination: { name: 'feature/cart' }, job: 'Total' });
  expect(f.jobOf('two').id).not.toBe(f.jobOf('one').id);
  expect(f.folders()).toHaveLength(4);
});

test('a branch checked out in the main folder is used there', () => {
  const f = fixture();
  put(f.repo, 'mine.txt', 'mine\n');
  const agent = f.launch('one', { destination: { name: 'main' } });
  expect(read(agent.isolatedSpace!, 'mine.txt')).toBe('mine\n');
  expect(f.folders()).toHaveLength(2);
  const found = destinationFolder(f.carnet, f.repo, {
    name: 'main',
    starts: {},
  });
  expect(found).toMatchObject({ path: f.repo, place: 'the main folder of api' });
});

test('a call after a crash between the branch and the folder carries on', () => {
  const f = fixture();
  git(f.repo, 'branch', 'feature/cart', 'main');
  f.launch('one', { destination: NEW });
  expect(f.folderOf('feature/cart')).toBeDefined();
});

test('a job opened again gets its folder back after the cleanup', () => {
  const f = fixture();
  const first = f.launch('one', { destination: NEW });
  const job = f.jobOf('one').id;
  const folder = f.folderOf('feature/cart')!;
  f.carnet.agents.drop(SESSION, first.name, 'done');
  gitCleanup(f.carnet, () => {});
  expect(existsSync(folder)).toBe(false);
  f.launch('two', { job });
  expect(existsSync(join(f.folderOf('feature/cart')!, 'mod.txt'))).toBe(true);
});

test('a folder deleted by hand is made again at its path, a deleted branch never', () => {
  const f = fixture();
  f.launch('one', { destination: NEW });
  const job = f.jobOf('one').id;
  const folder = f.folderOf('feature/cart')!;
  rmSync(folder, { recursive: true, force: true });
  f.launch('two', { job });
  expect(f.folderOf('feature/cart')).toBe(folder);
  expect(existsSync(join(folder, 'mod.txt'))).toBe(true);

  git(f.repo, 'worktree', 'remove', '--force', folder);
  git(f.repo, 'branch', '-D', 'feature/cart');
  expect(() => f.launch('three', { job })).toThrow('never made again');
  expect(f.branches()).not.toContain('feature/cart');
});

test('applied work left in a folder that left the branch stops everything', () => {
  const f = fixture();
  f.launch('one', { destination: NEW });
  const job = f.jobOf('one').id;
  const folder = f.folderOf('feature/cart')!;
  put(folder, 'applied.txt', 'applied\n');
  git(folder, 'checkout', '-q', '-b', 'elsewhere');
  const { applies } = f.carnet;
  vi.spyOn(applies, 'status').mockReturnValue([
    { repo: folder, queue: [], stack: [{ id: 1, agent: 'one', state: 'applied' }] } as never,
  ]);
  vi.spyOn(applies, 'providerData').mockReturnValue({ ref: 'refs/heads/feature/cart' });
  vi.spyOn(applies, 'agentId').mockReturnValue(f.carnet.agents.get(SESSION, 'one')!.id);
  expect(() => f.launch('two', { job })).toThrow('which left feature/cart');
  expect(f.folderOf('feature/cart')).toBeUndefined();
  expect(f.folders()).toHaveLength(3);
});

test('several repos are named, and one needed later gets the branch from the same from', () => {
  const f = fixture(['api', 'web']);
  const [api, web] = f.repos as [string, string];
  expect(() => f.launch('one', { destination: NEW, repo: 'api' })).toThrow('(api, web)');

  f.launch('one', { destination: { ...NEW, repos: ['api'] }, repo: 'api' });
  expect(f.branches(web)).toEqual(['main']);
  f.launch('two', { job: f.jobOf('one').id, repo: 'web' });
  expect(f.head(web, 'feature/cart')).toBe(f.head(web, 'main'));
  expect(f.folderOf('feature/cart', web)).toContain('web-feature-cart-');
  expect(Object.keys(destinationOf(f.jobOf('one'))!.starts).sort()).toEqual([api, web]);
});

test('a read-only agent records the destination and makes no folder', () => {
  const f = fixture();
  f.launch('look', { kind: 'research', destination: NEW });
  expect(destinationOf(f.jobOf('look'))?.name).toBe('feature/cart');
  expect(f.branches()).toContain('feature/cart');
  expect(f.folders()).toEqual([f.repo]);
});

test('a proposal keeps its destination at launch, unless it was taken out', () => {
  const f = fixture();
  const propose = (name: string) =>
    f.carnet.launchProposals.propose(SESSION, {
      name,
      task: 't',
      kind: 'implement',
      mode: 'cold',
      mission: 'm',
      destination: NEW,
    }).id;
  f.launch('one', { proposal: propose('one') });
  expect(destinationOf(f.jobOf('one'))?.name).toBe('feature/cart');
  f.launch('two', { proposal: propose('two'), cleared: ['destination'] });
  expect(f.jobOf('two').destination).toBeNull();
});

const hook = (repo: string) => {
  const path = join(repo, '.git/hooks/post-checkout');
  writeFileSync(path, '#!/bin/sh\nexit 1\n');
  chmodSync(path, 0o755);
  return () => rmSync(path);
};

const advance = (repo: string) => {
  put(repo, 'later.txt', 'later\n');
  git(repo, 'add', 'later.txt');
  git(repo, 'commit', '-q', '-m', 'later');
};

test('a folder a failing hook leaves goes, and the next launch starts from the new from', () => {
  const f = fixture();
  const remove = hook(f.repo);
  expect(() => f.launch('one', { destination: NEW })).toThrow('worktree add');
  expect(f.branches()).toEqual(['main']);
  expect(f.folders()).toEqual([f.repo]);
  expect(readdirSync(join(worktreesDirectory(f.carnet.workspace!), 'branches'))).toEqual([]);

  remove();
  advance(f.repo);
  const agent = f.launch('two', { destination: NEW });
  expect(read(agent.isolatedSpace!, 'later.txt')).toBe('later\n');
});

test('a hook failing while a deleted folder is made again leaves it deleted', () => {
  const f = fixture();
  f.launch('one', { destination: NEW });
  const job = f.jobOf('one').id;
  const folder = f.folderOf('feature/cart')!;
  rmSync(folder, { recursive: true, force: true });
  const remove = hook(f.repo);
  expect(() => f.launch('two', { job })).toThrow('worktree add');
  expect(existsSync(folder)).toBe(false);
  expect(f.folderOf('feature/cart')).toBe(folder);
  expect(f.branches()).toContain('feature/cart');

  remove();
  f.launch('two', { job });
  expect(existsSync(join(folder, 'mod.txt'))).toBe(true);
});

test('a reviewer takes a worktree only between jobs with the same destination', () => {
  const f = fixture();
  f.launch('aimed', { destination: NEW, job: 'Cart' });
  f.launch('plain', { job: 'Total' });
  const takeover = (reviewer: string, target: string, job: string) => {
    f.carnet.agents.update(SESSION, target, { status: 'review' });
    f.launch(reviewer, { kind: 'review', target, job: f.jobOf(job).id });
    return () => f.carnet.agents.promoteWith(SESSION, reviewer, { kind: 'implement' });
  };
  expect(takeover('over-plain', 'plain', 'aimed')).toThrow('delivers elsewhere');
  expect(takeover('over-aimed', 'aimed', 'plain')).toThrow('delivers elsewhere');
});

test('no other starting point is taken in a job with a destination', () => {
  const f = fixture();
  f.launch('one', { destination: NEW });
  const job = f.jobOf('one').id;
  expect(() => f.launch('a', { job, baseCommit: 'main' })).toThrow('leave base_commit out');
  expect(() => f.launch('b', { job, kind: 'free', isolated: '/wt/b' })).toThrow(
    'leave isolated out',
  );
  f.launch('look', { job, kind: 'research' });
  expect(() =>
    f.carnet.agents.promoteWith(SESSION, 'look', { kind: 'implement', baseCommit: 'main' }),
  ).toThrow('leave base_commit out');
  f.launch('c', { job, kind: 'free', isolated: false });
});

test('a job that holds no from takes one for a repo without the branch', () => {
  const f = fixture(['api', 'web']);
  const [api, web] = f.repos as [string, string];
  git(api, 'branch', 'dest');
  f.launch('one', { destination: { name: 'dest', repos: ['api'] }, repo: 'api' });
  const job = f.jobOf('one').id;
  expect(() => f.launch('two', { job, repo: 'web' })).toThrow('give the destination from');
  f.launch('two', { job, repo: 'web', destination: { name: 'dest', from: 'main' } });
  expect(f.head(web, 'dest')).toBe(f.head(web, 'main'));
  expect(destinationOf(f.jobOf('one'))?.from).toBe('main');
});

test('an orchestrator fix whose step target is dropped starts from the job it opens', () => {
  const f = fixture();
  f.launch('one', { destination: NEW });
  put(f.folderOf('feature/cart')!, 'applied.txt', 'applied\n');
  vi.spyOn(f.carnet.agents, 'taskBrief').mockReturnValue({ refs: ['spec#cart'] });
  const agent = f.carnet.agents.create(
    SESSION,
    { name: 'fix', task: 't', kind: 'implement', cold: true, mission: 'm', target: 'one' },
    true,
  ).agent;
  expect(agent.job).not.toBe(f.jobOf('one').id);
  expect(f.jobOf('fix').destination).toBeNull();
  expect(existsSync(join(agent.isolatedSpace!, 'applied.txt'))).toBe(false);
});

test('a copy of the data writes nothing in the real repos', () => {
  const f = fixture();
  writeFileSync(join(f.env.RUCHER_HOME!, 'copy.json'), '{}');
  expect(() => f.launch('one', { destination: NEW })).toThrow('Outside this copy');
  expect(f.branches()).toEqual(['main']);
});

test('a repo of the workspace that is gone does not stop the look at its locks', () => {
  const root = tempDirectory();
  const workspace = { repos: [{ name: 'web', path: join(root, 'web') }] } as unknown as Workspace;
  const destination = { name: 'feature/cart', starts: {} };
  expect(destinationTouches(workspace, destination, join(root, 'web'))).toBe(true);
  expect(destinationTouches(workspace, destination, join(root, 'api'))).toBe(false);
});

// A rebase stopped on a conflict: the folder's HEAD is detached, at the tip of main.
function stopRebase(repo: string, folder: string): void {
  for (const [at, text] of [
    [folder, 'ours\n'],
    [repo, 'theirs\n'],
  ] as const) {
    put(at, 'mod.txt', text);
    git(at, 'commit', '-q', '-a', '-m', text.trim());
  }
  expect(() => git(folder, 'rebase', 'main')).toThrow();
}

// A commit of the detached HEAD that no branch holds.
function commitInRebase(folder: string): string {
  put(folder, 'mod.txt', 'both\n');
  git(folder, 'commit', '-q', '-a', '-m', 'both');
  return git(folder, 'rev-parse', 'HEAD').trim().slice(0, 8);
}

function rebasing() {
  const f = fixture();
  const first = f.launch('one', { destination: NEW });
  const job = f.jobOf('one').id;
  const folder = f.folderOf('feature/cart')!;
  stopRebase(f.repo, folder);
  const clean = (options: { force?: boolean; dryRun?: boolean } = {}) => {
    const lines: string[] = [];
    gitCleanup(f.carnet, (line) => lines.push(line), options);
    return lines.filter((line) => line.includes(folder)).join('\n');
  };
  const close = () => f.carnet.agents.drop(SESSION, first.name, 'done');
  const lose = () => rmSync(folder, { recursive: true, force: true });
  return { ...f, job, folder, clean, close, lose };
}

test('a launch is refused while the folder is in a rebase of the destination', () => {
  const f = rebasing();
  expect(() => f.launch('two', { job: f.job })).toThrow(
    `${f.folder} is in the middle of a rebase of feature/cart: finish or abort the rebase there`,
  );
  expect(f.carnet.agents.get(SESSION, 'two')).toBeUndefined();
});

test('the main folder in a rebase of the destination is named too', () => {
  const f = fixture();
  git(f.repo, 'checkout', '-q', '-b', 'topic');
  git(f.repo, 'branch', '-f', 'main', 'HEAD');
  git(f.repo, 'checkout', '-q', 'main');
  git(f.repo, 'branch', 'other');
  put(f.repo, 'mod.txt', 'ours\n');
  git(f.repo, 'commit', '-q', '-a', '-m', 'ours');
  git(f.repo, 'checkout', '-q', 'other');
  put(f.repo, 'mod.txt', 'theirs\n');
  git(f.repo, 'commit', '-q', '-a', '-m', 'theirs');
  git(f.repo, 'checkout', '-q', 'main');
  expect(() => git(f.repo, 'rebase', 'other')).toThrow();

  expect(() => f.launch('one', { destination: { name: 'main' } })).toThrow(
    `${f.repo} is in the middle of a rebase of main`,
  );
});

test('a folder gone mid-rebase, its commits in a branch, loses its record alone', () => {
  const f = rebasing();
  const other = join(tempDirectory('other-'), 'folder');
  git(f.repo, 'worktree', 'add', '-q', '-b', 'kept', other);
  rmSync(other, { recursive: true, force: true });
  f.lose();

  f.launch('two', { job: f.job });

  expect(existsSync(join(f.folderOf('feature/cart')!, 'mod.txt'))).toBe(true);
  expect(f.folders()).toContain(other);
  expect(f.folders()).not.toContain(f.folder);
});

test('a folder gone mid-rebase keeps its record while a commit is in no branch', () => {
  const f = rebasing();
  const commit = commitInRebase(f.folder);
  f.lose();

  expect(() => f.launch('two', { job: f.job })).toThrow(
    `${f.folder} is gone in the middle of a rebase of feature/cart, and commit ${commit} is in no branch`,
  );
  expect(f.folders()).toContain(f.folder);

  git(f.repo, 'branch', 'rescued', commit);
  f.launch('two', { job: f.job });
  expect(f.folderOf('feature/cart')).toBeDefined();
});

// Stopped on a conflict with unsaved work put aside, and a commit made meanwhile if asked.
function autostashed() {
  const f = fixture();
  const first = f.launch('one', { destination: NEW });
  const job = f.jobOf('one').id;
  const folder = f.folderOf('feature/cart')!;
  for (const [at, text] of [
    [folder, 'ours\n'],
    [f.repo, 'theirs\n'],
  ] as const) {
    put(at, 'mod.txt', text);
    git(at, 'commit', '-q', '-a', '-m', text.trim());
  }
  put(folder, 'user.txt', 'unsaved\n');
  expect(() => git(folder, 'rebase', '--autostash', 'main')).toThrow();
  const record = git(folder, 'rev-parse', '--absolute-git-dir').trim();
  const stash = read(record, 'rebase-merge/autostash').slice(0, 8);
  f.carnet.agents.drop(SESSION, first.name, 'done');
  const clean = (force = false) => {
    const lines: string[] = [];
    gitCleanup(f.carnet, (line) => lines.push(line), { force });
    return lines.filter((line) => line.includes(folder)).join('\n');
  };
  const lose = () => rmSync(folder, { recursive: true, force: true });
  return { ...f, job, folder, stash, clean, lose };
}

test('every commit in no branch is named, the detached HEAD and the autostash', () => {
  const f = autostashed();
  const commit = commitInRebase(f.folder);
  f.lose();

  expect(() => f.launch('two', { job: f.job })).toThrow(
    `commits ${commit}, ${f.stash} are in no branch: make a branch of each`,
  );
  git(f.repo, 'branch', 'rescued', commit);
  expect(() => f.launch('two', { job: f.job })).toThrow(`commit ${f.stash} is in no branch`);
  git(f.repo, 'branch', 'stashed', f.stash);
  f.launch('two', { job: f.job });
  expect(f.folderOf('feature/cart')).toBeDefined();
});

test('a folder back on the branch with its rebase under way is not used nor removed', () => {
  const f = autostashed();
  git(f.folder, 'reset', '-q', '--hard');
  git(f.folder, 'checkout', '-q', '--ignore-other-worktrees', 'feature/cart');

  expect(() => f.launch('two', { job: f.job })).toThrow('is in the middle of a rebase of');
  expect(f.clean(true)).toContain('a rebase under way');
  expect(existsSync(f.folder)).toBe(true);

  f.lose();
  expect(() => f.launch('two', { job: f.job })).toThrow(`commit ${f.stash} is in no branch`);
  expect(f.clean()).toContain(`commit ${f.stash} is in no branch`);
  expect(f.folders()).toContain(f.folder);
});

const DETACHED = {
  rebase(repo: string, folder: string) {
    put(repo, 'mod.txt', 'theirs\n');
    git(repo, 'commit', '-q', '-a', '-m', 'theirs');
    expect(() => git(folder, 'rebase', 'main')).toThrow();
  },
  bisect(_: string, folder: string) {
    git(folder, 'bisect', 'start');
    git(folder, 'checkout', '-q', '--detach', 'main');
  },
};

test.each(
  (['rebase', 'bisect'] as const).flatMap((operation) =>
    [false, true].map((force) => [operation, force] as const),
  ),
)(
  'a %s started from a detached HEAD keeps the commit it started from, force %s',
  (operation, force) => {
    const f = fixture();
    const first = f.launch('one', { destination: NEW });
    const folder = f.folderOf('feature/cart')!;
    git(folder, 'checkout', '-q', '--detach');
    const commit = commitInRebase(folder);
    DETACHED[operation](f.repo, folder);
    f.carnet.agents.drop(SESSION, first.name, 'done');
    rmSync(folder, { recursive: true, force: true });
    const lines: string[] = [];

    gitCleanup(f.carnet, (line) => lines.push(line), { force });

    const said = lines.find((line) => line.includes(folder));
    expect(said).toContain(`kept the folder ${folder}: no branch checked out`);
    expect(said).toContain(
      `is gone in the middle of a ${operation}, and commit ${commit} is in no branch`,
    );
    expect(f.folders()).toContain(folder);
  },
);

test('the commits a branch moved during its rebase left behind are kept', () => {
  const f = rebasing();
  const record = git(f.folder, 'rev-parse', '--absolute-git-dir').trim();
  const start = read(record, 'rebase-merge/orig-head').slice(0, 8);
  git(f.repo, 'update-ref', 'refs/heads/feature/cart', 'main');
  f.lose();

  expect(() => f.launch('two', { job: f.job })).toThrow(`commit ${start} is in no branch`);
});

test('a folder made again empty mid-rebase loses its record and is made anew', () => {
  const f = rebasing();
  f.lose();
  mkdirSync(f.folder);

  f.launch('two', { job: f.job });

  expect(existsSync(join(f.folderOf('feature/cart')!, 'mod.txt'))).toBe(true);
});

test('a folder that lost its .git mid-rebase and holds files is left to be moved', () => {
  const f = rebasing();
  f.close();
  f.lose();
  put(f.folder, 'kept.txt', 'kept\n');
  const said = `${f.folder} has lost its .git in the middle of a rebase of feature/cart: delete or move that folder`;

  expect(() => f.launch('two', { job: f.job })).toThrow(said);
  expect(f.clean({ force: true })).toContain(said);
  expect(read(f.folder, 'kept.txt')).toBe('kept\n');
});

test('the cleanup removes a folder made again empty mid-rebase', () => {
  const f = rebasing();
  f.close();
  f.lose();
  mkdirSync(f.folder);

  expect(f.clean({ dryRun: true })).toContain('would remove');
  expect(existsSync(f.folder)).toBe(true);
  expect(f.clean()).toContain('removed the folder');
  expect(existsSync(f.folder)).toBe(false);
});

test.each([false, true])('the cleanup keeps a locked folder gone mid-rebase, force %s', (force) => {
  const f = rebasing();
  f.close();
  git(f.repo, 'worktree', 'lock', f.folder);
  f.lose();

  expect(f.clean({ force })).toBe(`kept the folder ${f.folder} of feature/cart: locked`);
});

test('a folder in a bisect of the destination is refused, then followed once gone', () => {
  const f = fixture();
  const first = f.launch('one', { destination: NEW });
  const job = f.jobOf('one').id;
  const folder = f.folderOf('feature/cart')!;
  for (const text of ['one', 'two', 'three']) {
    put(folder, 'mod.txt', `${text}\n`);
    git(folder, 'commit', '-q', '-a', '-m', text);
  }
  git(folder, 'bisect', 'start', 'HEAD', 'HEAD~2');

  expect(() => f.launch('two', { job })).toThrow(
    `${folder} is in the middle of a bisect of feature/cart: run git bisect reset there`,
  );
  f.carnet.agents.drop(SESSION, first.name, 'done');
  const lines: string[] = [];
  gitCleanup(f.carnet, (line) => lines.push(line), { force: true });
  expect(lines.join('\n')).toContain('a bisect under way');

  rmSync(folder, { recursive: true, force: true });
  f.launch('three', { job });
  expect(f.folderOf('feature/cart')).toBeDefined();
});

test('a locked folder gone mid-rebase is left alone', () => {
  const f = rebasing();
  git(f.repo, 'worktree', 'lock', f.folder);
  f.lose();

  expect(() => f.launch('two', { job: f.job })).toThrow('is missing and locked');
  expect(f.folders()).toContain(f.folder);
});

test.each([false, true])('the cleanup keeps a folder in a rebase, force %s', (force) => {
  const f = rebasing();
  f.close();

  expect(f.clean({ force })).toBe(
    `kept the folder ${f.folder} of feature/cart: a rebase under way (finish or abort it there), uncommitted changes`,
  );
});

test.each([false, true])('the cleanup drops a folder gone mid-rebase, force %s', (force) => {
  const f = rebasing();
  f.close();
  f.lose();

  expect(f.clean({ force, dryRun: true })).toBe(
    `would remove the folder ${f.folder} of feature/cart, the branch stays`,
  );
  expect(f.folders()).toContain(f.folder);
  expect(f.clean({ force })).toBe(
    `removed the folder ${f.folder} of feature/cart, the branch stays`,
  );
  expect(f.folders()).not.toContain(f.folder);
  expect(f.branches()).toContain('feature/cart');
});

test.each([false, true])(
  'the cleanup keeps the record of a commit in no branch, force %s',
  (force) => {
    const f = rebasing();
    const commit = commitInRebase(f.folder);
    f.close();
    f.lose();

    expect(f.clean({ force })).toContain(`commit ${commit} is in no branch`);
    expect(f.folders()).toContain(f.folder);
  },
);

test('the cleanup names what git ignores at the top of the folder it removes', () => {
  const f = fixture();
  put(f.repo, '.git/info/exclude', '.env\nnode_modules/\n*.log\n');
  put(f.repo, 'src/app.txt', 'app\n');
  git(f.repo, 'add', '-A');
  git(f.repo, 'commit', '-q', '-m', 'src');
  const first = f.launch('one', { destination: NEW });
  const folder = f.folderOf('feature/cart')!;
  put(folder, '.env', 'x\n');
  put(folder, 'node_modules/pkg/index.js', 'x\n');
  put(folder, 'src/deep.log', 'x\n');
  f.carnet.agents.drop(SESSION, first.name, 'done');
  const lines: string[] = [];

  gitCleanup(f.carnet, (line) => lines.push(line), { dryRun: true });
  gitCleanup(f.carnet, (line) => lines.push(line));

  const named = `the folder ${folder} of feature/cart, the branch stays; also removed: .env, node_modules/`;
  expect(lines.filter((line) => line.includes(folder))).toEqual([
    `would remove ${named}`,
    `removed ${named}`,
  ]);
  expect(existsSync(folder)).toBe(false);
});
