import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { reviewTargetDirectory } from '@rucher/system';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { prepareReviewTarget, rangeProblem, targetStamp } from '../src/code/review-diff.ts';
import { type Fixture, git, makeFixture, mark, put, read, SESSION } from './apply-fixture.ts';

vi.setConfig({ testTimeout: 30_000 });

const fixtures: Fixture[] = [];
const fixture = (repos?: string[]) => {
  const made = makeFixture(repos);
  fixtures.push(made);
  return made;
};
afterEach(() => {
  for (const made of fixtures.splice(0)) made.dispose();
});

const carnetOf = (f: Fixture) => f.store.workspace('shop');
const openJob = (f: Fixture, title: string) => carnetOf(f).jobs.open(SESSION, title).id;

async function review(
  f: Fixture,
  job: number,
  target = 'job',
  repos?: string[],
  encoding: BufferEncoding = 'utf8',
) {
  const carnet = carnetOf(f);
  const agent = carnet.agents.start(SESSION, {
    name: 'whole',
    kind: 'review',
    target,
    wholeJob: true,
    task: 'review it all',
    job,
  });
  const read = { session: SESSION, job, target, repos, reader: agent.id };
  (await prepareReviewTarget(carnet, read)).place(agent.id);
  const directory = reviewTargetDirectory(carnet.workspace!, agent.id);
  const patches = Object.fromEntries(
    readdirSync(directory)
      .filter((name) => name.endsWith('.patch'))
      .map((name) => [name, readFileSync(join(directory, name), encoding)]),
  );
  return { text: readFileSync(join(directory, 'target.md'), 'utf8'), patches };
}

// The lines a patch adds and removes.
const changed = (patch: string) =>
  patch
    .split('\n')
    .filter((line) => /^[+-](?![+-]{2} )/.test(line))
    .sort();

async function applied(
  f: Fixture,
  name: string,
  job: number,
  edit: (worktree: string) => void,
): Promise<void> {
  edit(f.integrated(name, { job }));
  expect((await f.apply(name))?.state).toBe('applied');
}

describe('the whole job', () => {
  test('holds what its agents applied and nothing of the user, another job or a commit', async () => {
    const f = fixture();
    const job = openJob(f, 'cart');
    const other = openJob(f, 'other');
    mark(f.repo, 'mod.txt', 40, 'USER-BEFORE');
    await applied(f, 'one', job, (path) => mark(path, 'mod.txt', 3, 'ONE'));
    mark(f.repo, 'mod.txt', 30, 'USER-BETWEEN');
    await applied(f, 'elsewhere', other, (path) => mark(path, 'mod.txt', 20, 'OTHER-JOB'));
    await applied(f, 'two', job, (path) => {
      mark(path, 'mod.txt', 10, 'TWO');
      put(path, 'new.txt', 'new\n');
    });
    await f.engine.commit(SESSION, { agents: ['one'], message: 'one' });
    git(f.repo, 'commit', '-q', '--allow-empty', '-m', 'since');
    mark(f.repo, 'other.txt', 1, 'USER-AFTER');

    const { text, patches } = await review(f, job);

    expect(Object.keys(patches)).toEqual(['api.patch']);
    expect(changed(patches['api.patch']!)).toEqual([
      '+line 10 TWO',
      '+line 3 ONE',
      '+new',
      '-line 10',
      '-line 3',
    ]);
    expect(text).toContain('api.patch');
    expect(text).not.toContain('apart');
  });

  test('shows apply by apply a file where another change lies between its applies', async () => {
    const f = fixture();
    const job = openJob(f, 'cart');
    await applied(f, 'one', job, (path) => mark(path, 'mod.txt', 3, 'ONE'));
    mark(f.repo, 'mod.txt', 4, 'USER');
    await applied(f, 'two', job, (path) => {
      put(path, 'mod.txt', read(path, 'mod.txt').replace('line 4 USER', 'line 4 USER TWO'));
      mark(path, 'other.txt', 2, 'TWO');
    });

    const { text, patches } = await review(f, job);

    expect(changed(patches['api.patch']!)).toEqual(['+line 2 TWO', '-line 2']);
    expect(patches['api-apart.patch']).toContain('# apply of one');
    expect(patches['api-apart.patch']).toContain('+line 4 USER TWO');
    expect(text).toContain('apply by apply, for mod.txt');
    expect(text).toContain('cannot be told apart');
  });

  test('leaves out what was taken back and says what was never applied', async () => {
    const f = fixture();
    const job = openJob(f, 'cart');
    await applied(f, 'one', job, (path) => mark(path, 'mod.txt', 3, 'ONE'));
    await applied(f, 'two', job, (path) => mark(path, 'other.txt', 3, 'TWO'));
    f.agent('three', { job });
    carnetOf(f).agents.drop(SESSION, 'three', 'dropped');
    await f.engine.unapply(SESSION, 'one');

    const { text, patches } = await review(f, job);

    expect(changed(patches['api.patch']!)).toEqual(['+line 3 TWO', '-line 3']);
    expect(text).toContain('An apply of one was taken back');
    expect(text).toContain('three has no applied work');
  });

  test('says which files the checkout holds otherwise since', async () => {
    const f = fixture();
    const job = openJob(f, 'cart');
    await applied(f, 'one', job, (path) => mark(path, 'mod.txt', 3, 'ONE'));
    mark(f.repo, 'mod.txt', 3, 'USER');

    const { text, patches } = await review(f, job);

    expect(changed(patches['api.patch']!)).toEqual(['+line 3 ONE', '-line 3']);
    expect(text).toContain('something else than was applied in mod.txt');
  });

  test('holds a diff of several megabytes whole', async () => {
    const f = fixture();
    const job = openJob(f, 'cart');
    const big = 'a long line of a generated file\n'.repeat(100_000);
    await applied(f, 'one', job, (path) => put(path, 'big.txt', big));

    const { patches } = await review(f, job);

    expect(changed(patches['api.patch']!)).toHaveLength(100_000);
  });

  test('keeps the bytes of a file that is not UTF-8', async () => {
    const f = fixture();
    const job = openJob(f, 'cart');
    const latin = (word: string) => Buffer.from(`${word}\n`, 'latin1');
    put(f.repo, 'latin.txt', latin('caf\xe9'));
    git(f.repo, 'add', 'latin.txt');
    git(f.repo, 'commit', '-qm', 'latin');
    await applied(f, 'one', job, (path) => put(path, 'latin.txt', latin('caf\xe8')));

    const { patches } = await review(f, job, 'job', undefined, 'latin1');

    expect(changed(patches['api.patch']!)).toEqual(['+caf\xe8', '-caf\xe9']);
  });

  test('does not call an ignored file of the job changed while it stands', async () => {
    const f = fixture();
    const job = openJob(f, 'cart');
    put(f.repo, '.gitignore', '*.log\n');
    git(f.repo, 'add', '.gitignore');
    git(f.repo, 'commit', '-qm', 'ignore');
    await applied(f, 'one', job, (path) => {
      put(path, 'kept.log', 'kept\n');
      git(path, 'add', '-f', 'kept.log');
    });

    const { text, patches } = await review(f, job);

    expect(patches['api.patch']).toContain('kept.log');
    expect(text).not.toContain('something else than was applied');
  });

  test('stamps differently once the job applied more', async () => {
    const f = fixture();
    const job = openJob(f, 'cart');
    await applied(f, 'one', job, (path) => mark(path, 'mod.txt', 3, 'ONE'));
    const stamp = () => targetStamp(carnetOf(f), { session: SESSION, job, target: 'job' });
    const first = stamp();

    expect(stamp()).toBe(first);
    await applied(f, 'two', job, (path) => mark(path, 'other.txt', 3, 'TWO'));

    expect(stamp()).not.toBe(first);
  });

  test('gives one diff per repo', async () => {
    const f = fixture(['api', 'web']);
    const job = openJob(f, 'cart');
    await applied2(f, 'one', job, f.repos[0]!, 'mod.txt');
    await applied2(f, 'two', job, f.repos[1]!, 'other.txt');

    const { patches } = await review(f, job);

    expect(Object.keys(patches).sort()).toEqual(['api.patch', 'web.patch']);
    expect(patches['web.patch']).toContain('other.txt');
    expect(patches['web.patch']).not.toContain('mod.txt');
  });
});

async function applied2(f: Fixture, name: string, job: number, repo: string, file: string) {
  mark(f.integrated(name, { repo, job }), file, 3, name);
  expect((await f.apply(name))?.state).toBe('applied');
}

describe('a range', () => {
  const branched = (f: Fixture, repo = f.repo) => {
    git(repo, 'checkout', '-q', '-b', 'feature');
    mark(repo, 'mod.txt', 5, 'COMMITTED');
    git(repo, 'commit', '-qam', 'feature');
  };

  test('gives what git says, then what is applied when it ends on the current branch', async () => {
    const f = fixture();
    const job = openJob(f, 'cart');
    branched(f);
    await applied(f, 'one', job, (path) => mark(path, 'other.txt', 3, 'ONE'));
    mark(f.repo, 'user.txt', 1, 'USER');

    const { text, patches } = await review(f, job, 'main:main..feature');

    expect(patches['range.patch']).toBe(
      git(f.repo, 'diff', '--no-color', '-M', 'main..feature', '--'),
    );
    expect(changed(patches['uncommitted.patch']!)).toEqual(['+line 3 ONE', '-line 3']);
    expect(text).toContain('applied and not committed, no part of the range');
    expect(text).toContain('any other is left out');
  });

  test('warns about what is applied as the job does', async () => {
    const f = fixture();
    const job = openJob(f, 'cart');
    branched(f);
    await applied(f, 'one', job, (path) => mark(path, 'other.txt', 3, 'ONE'));
    mark(f.repo, 'other.txt', 3, 'USER');

    const { text } = await review(f, job, 'main:main..feature');

    expect(text).toContain('something else than was applied in other.txt');
  });

  test('leaves what is applied out of a range that ends elsewhere', async () => {
    const f = fixture();
    const job = openJob(f, 'cart');
    branched(f);
    git(f.repo, 'checkout', '-q', 'main');
    await applied(f, 'one', job, (path) => mark(path, 'other.txt', 3, 'ONE'));

    const { patches } = await review(f, job, 'main:main..feature');

    expect(Object.keys(patches)).toEqual(['range.patch']);
  });

  test('is refused when git does not know it, when empty, or with several repos', () => {
    const f = fixture(['api', 'web']);
    const problem = (target: string, repos?: string[]) =>
      rangeProblem(carnetOf(f), { target, repos });
    branched(f, f.repos[0]!);

    expect(problem('main:main..nowhere')).toContain('git does not know nowhere');
    expect(problem('main:feature')).toContain('is no range');
    expect(problem('main:--output=x..main')).toContain('no range of commits');
    expect(problem('main:main..main', ['web'])).toContain('empty in web');
    expect(problem('main:HEAD..HEAD')).toContain('several repos');
    expect(problem('main:HEAD..HEAD', ['api', 'web'])).toContain('one repo');
    expect(problem('main:main..feature')).toBeUndefined();
  });
});

test('writing one ends when it is aborted, and leaves nothing behind', async () => {
  const f = fixture();
  const job = openJob(f, 'cart');
  await applied(f, 'one', job, (path) => mark(path, 'mod.txt', 3, 'ONE'));
  const carnet = carnetOf(f);
  const stop = new AbortController();
  const written = prepareReviewTarget(
    carnet,
    { session: SESSION, job, target: 'job' },
    stop.signal,
  );
  stop.abort();
  await expect(written).rejects.toThrow(/failed/);
  const staging = dirname(reviewTargetDirectory(carnet.workspace!, 0));
  expect(readdirSync(staging).filter((name) => name.startsWith('.staging-'))).toEqual([]);
});

describe('a job with a destination', () => {
  const NEW = { name: 'feature/cart', from: 'main' };

  function aimed() {
    const f = makeFixture(['api'], undefined, true);
    fixtures.push(f);
    const carnet = carnetOf(f);
    const { agent } = carnet.agents.create(SESSION, {
      name: 'one',
      task: 'one',
      kind: 'implement',
      cold: true,
      mission: 'm',
      destination: NEW,
    });
    const job = agent.job!;
    const folder = git(f.repo, 'worktree', 'list', '--porcelain')
      .split('\n\n')
      .find((block) => block.includes('branch refs/heads/feature/cart'))!
      .split('\n')[0]!
      .slice('worktree '.length);
    const commit = (where: string, file: string) => {
      put(where, file, `${file}\n`);
      git(where, 'add', '-A');
      git(where, 'commit', '-q', '-m', file);
      return git(where, 'rev-parse', 'HEAD').trim();
    };
    return { f, carnet, job, folder, commit };
  }

  test('a job review reads the destination folder, and its reviewer can be promoted to fix', async () => {
    const { f, carnet, job, folder, commit } = aimed();
    commit(f.repo, 'main-only.txt');
    const before = git(folder, 'rev-parse', 'HEAD').trim();
    const after = commit(folder, 'cart.txt');
    const entry = {
      id: 1,
      agent: 'one',
      state: 'committed',
      repos: [{ repo: folder, files: ['cart.txt'] }],
    };
    vi.spyOn(carnet.applies, 'ofJob').mockReturnValue([entry as never]);
    vi.spyOn(carnet.applies, 'providerData').mockReturnValue({ before, after });
    vi.spyOn(carnet.applies, 'agentId').mockReturnValue(-1);

    const { text, patches } = await review(
      { ...f, store: { workspace: () => carnet } as never },
      job,
    );

    expect(text).toContain(`repo api (${folder})`);
    expect(changed(patches['api.patch']!)).toEqual(['+cart.txt']);
    const promoted = carnet.agents.promoteWith(SESSION, 'whole', {
      kind: 'implement',
      mission: 'fix it',
    }).agent;
    expect(read(promoted.isolatedSpace!, 'cart.txt')).toBe('cart.txt\n');
    vi.restoreAllMocks();
  });

  test('a range is read in the destination, its folder there or not', async () => {
    const { f, carnet, job, folder, commit } = aimed();
    commit(f.repo, 'main-only.txt');
    commit(folder, 'cart.txt');
    const asked = { target: 'main:HEAD~1..HEAD', destination: NEW };
    const { text, patches } = await review(f, job, asked.target);
    expect(text).toContain(`in repo api (${folder})`);
    expect(changed(patches['range.patch']!)).toEqual(['+cart.txt']);
    expect(rangeProblem(carnet, asked)).toBeUndefined();

    git(f.repo, 'worktree', 'remove', '--force', folder);
    expect(rangeProblem(carnet, asked)).toBeUndefined();
    expect(rangeProblem(carnet, { ...asked, target: 'main:main..HEAD' })).toBe(undefined);
    expect(rangeProblem(carnet, { ...asked, target: 'main:feature/cart..@' })).toContain(
      'is empty',
    );
    expect(rangeProblem(carnet, { ...asked, target: 'main:main..HEAD@{0}' })).toContain(
      'does not know',
    );

    const starts = { [f.repo]: git(f.repo, 'rev-parse', 'main').trim() };
    git(f.repo, 'branch', '-D', 'feature/cart');
    expect(rangeProblem(carnet, { ...asked, destination: { ...NEW, starts } })).toContain(
      'does not know',
    );
  });
});
