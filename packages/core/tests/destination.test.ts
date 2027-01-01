import { deliverOf } from '@rucher/carnet';
import type { DestinationInput } from '@rucher/protocol';
import { worktreesDirectory } from '@rucher/system';
import { chmodSync, existsSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
