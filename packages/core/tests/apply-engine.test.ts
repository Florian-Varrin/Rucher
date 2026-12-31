import { chmodSync, existsSync, rmSync, symlinkSync, utimesSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import type { ApplyEntry } from '@rucher/protocol';
import { Git } from '../src/code/apply-git.ts';
import {
  applyRefs,
  files,
  type Fixture,
  git,
  indexBytes,
  makeFixture,
  mark,
  numbered,
  put,
  read,
  SESSION,
  staged,
  status,
} from './apply-fixture.ts';
import { LONG } from '../../system/tests/patience.ts';

// Real repos and processes: slow beside the other suites.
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

const blockOf = (entry: ApplyEntry | undefined) => entry!.blocked![0]!;
const applied = (entry: ApplyEntry | undefined) => {
  expect(entry).toMatchObject({ state: 'applied' });
  return entry!;
};

/** Everything a refused or conflicting apply must leave as it found it. */
function untouched(repo: string) {
  const before = { files: files(repo), index: indexBytes(repo), status: status(repo) };
  return () => {
    expect(files(repo)).toEqual(before.files);
    expect(indexBytes(repo).equals(before.index)).toBe(true);
    expect(status(repo)).toBe(before.status);
  };
}

const KINDS: Record<string, (tree: string) => void> = {
  modified: (w) => mark(w, 'mod.txt', 3, 'A'),
  added: (w) => {
    put(w, 'added.txt', numbered());
    git(w, 'add', 'added.txt');
  },
  untracked: (w) => put(w, 'untr.txt', numbered()),
  deleted: (w) => rmSync(join(w, 'del.txt')),
  renamed: (w) => git(w, 'mv', 'old.txt', 'new.txt'),
  'renamed and edited': (w) => {
    git(w, 'mv', 'old.txt', 'new.txt');
    mark(w, 'new.txt', 9, 'A');
  },
  binary: (w) => put(w, 'bin.dat', Buffer.from([3, 4, 0, 255])),
  'executable bit': (w) => chmodSync(join(w, 'run.sh'), 0o755),
  'staged by the agent': (w) => {
    mark(w, 'mod.txt', 3, 'A');
    git(w, 'add', 'mod.txt');
  },
  symlink: (w) => symlinkSync('mod.txt', join(w, 'link')),
  'committed by the agent': (w) => {
    mark(w, 'mod.txt', 3, 'A');
    git(w, 'commit', '-q', '-a', '-m', 'agent');
  },
  'file turned into a folder': (w) => {
    rmSync(join(w, 'del.txt'));
    put(w, 'del.txt/inner', 'x\n');
  },
  'odd names': (w) => {
    put(w, 'a b é.txt', 'a\n');
    put(w, 'new\nline', 'a\n');
  },
  'latin-1 content': (w) => put(w, 'latin.txt', Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])),
};

test.each(Object.entries(KINDS))('%s on a clean target', async (_, change) => {
  const f = fixture();
  const w = f.agent('one');
  change(w);
  const index = indexBytes(f.repo);

  applied(await f.apply('one'));

  expect(files(f.repo)).toEqual(files(w));
  expect(indexBytes(f.repo).equals(index)).toBe(true);
  expect(staged(f.repo)).toBe('');
});

test('a second agent edits the same path, started from the stack', async () => {
  const f = fixture();
  put(f.agent('one'), 'added.txt', 'first\n');
  applied(await f.apply('one'));
  const snapshot = await new Git(f.repo, f.env).snapshot();
  const two = f.agent('two', { base: snapshot });
  put(two, 'added.txt', 'first\nsecond\n');

  applied(await f.apply('two'));

  expect(read(f.repo, 'added.txt')).toBe('first\nsecond\n');
});

test('three applies without a commit, all started from HEAD', async () => {
  const f = fixture();
  const [one, two, three] = ['one', 'two', 'three'].map((name) => f.agent(name));
  mark(one!, 'mod.txt', 3, 'A1');
  put(one!, 'new1', '1\n');
  mark(two!, 'mod.txt', 20, 'A2');
  rmSync(join(two!, 'del.txt'));
  put(two!, 'new2', '2\n');
  mark(three!, 'mod.txt', 37, 'A3');
  git(three!, 'mv', 'old.txt', 'new.txt');
  const index = indexBytes(f.repo);

  const entries = await f.queue('one', 'two', 'three');
  while (await f.engine.runNext()) {
    // One at a time, in order.
  }

  const view = f.store.workspace('shop').applies.repo(f.repo);
  expect(view.stack.map((entry) => entry.agent)).toEqual(['one', 'two', 'three']);
  expect(view.queue).toEqual([]);
  expect(view.lock).toBeNull();
  expect(read(f.repo, 'mod.txt').match(/ A\d/g)).toEqual([' A1', ' A2', ' A3']);
  expect(existsSync(join(f.repo, 'del.txt'))).toBe(false);
  expect(existsSync(join(f.repo, 'new.txt'))).toBe(true);
  expect(indexBytes(f.repo).equals(index)).toBe(true);
  // Each stack entry keeps its own commits from git's collection.
  expect(applyRefs(f.repo)).toHaveLength(entries.length * 3);
  expect(f.store.workspace('shop').agents.require(SESSION, 'one').status).toBe('test');

  await f.engine.release(entries[0]!.id);
  expect(applyRefs(f.repo)).toHaveLength(6);
});

describe("the user's uncommitted work", () => {
  const edit = (repo: string) => {
    for (const path of ['user.txt', 'mod.txt']) {
      mark(repo, path, 5, 'STAGED');
      git(repo, 'add', path);
      mark(repo, path, 30, 'UNSTAGED');
    }
    put(repo, 'mine', 'mine\n');
  };

  test.each([
    ['a file with staged and unstaged edits', 'mod.txt'],
    ['another file', 'other.txt'],
  ])('stays when the agent edits %s', async (_, path) => {
    const f = fixture();
    const w = f.agent('one');
    mark(w, path, 18, 'AGENT');
    edit(f.repo);
    const index = indexBytes(f.repo);
    const diff = staged(f.repo);

    applied(await f.apply('one'));

    expect(staged(f.repo)).toBe(diff);
    expect(indexBytes(f.repo).equals(index)).toBe(true);
    expect(read(f.repo, path)).toContain('line 18 AGENT');
    expect(read(f.repo, 'user.txt')).toContain('line 30 UNSTAGED');
    expect(read(f.repo, 'mine')).toBe('mine\n');
  });

  test('an untracked file of the user, edited by an agent started from a snapshot', async () => {
    const f = fixture();
    put(f.repo, 'mine', 'a\n');
    const w = f.agent('one', { base: await new Git(f.repo, f.env).snapshot() });
    put(w, 'mine', 'a\nb\n');

    applied(await f.apply('one'));

    expect(read(f.repo, 'mine')).toBe('a\nb\n');
  });

  test('a file added with git add -N', async () => {
    const f = fixture();
    put(f.repo, 'intent', 'x\n');
    git(f.repo, 'add', '-N', 'intent');
    mark(f.agent('one'), 'mod.txt', 3, 'A');
    const index = indexBytes(f.repo);

    applied(await f.apply('one'));

    expect(indexBytes(f.repo).equals(index)).toBe(true);
    expect(read(f.repo, 'intent')).toBe('x\n');
  });

  test('a file marked assume-unchanged keeps its local edit', async () => {
    const f = fixture();
    git(f.repo, 'update-index', '--assume-unchanged', 'mod.txt');
    mark(f.repo, 'mod.txt', 2, 'LOCAL');
    mark(f.agent('one'), 'mod.txt', 30, 'A');
    const index = indexBytes(f.repo);

    applied(await f.apply('one'));

    expect(read(f.repo, 'mod.txt')).toContain('line 2 LOCAL');
    expect(read(f.repo, 'mod.txt')).toContain('line 30 A');
    expect(indexBytes(f.repo).equals(index)).toBe(true);
  });

  test('ignored files are neither carried over nor touched', async () => {
    const f = fixture();
    put(f.repo, 'ignored/u', 'keep\n');
    const w = f.agent('one');
    put(w, 'ignored/a', 'a\n');
    put(w, 'x.log', 'a\n');
    put(w, 'real', 'r\n');

    applied(await f.apply('one'));

    expect(read(f.repo, 'ignored/u')).toBe('keep\n');
    expect(existsSync(join(f.repo, 'ignored/a'))).toBe(false);
    expect(existsSync(join(f.repo, 'x.log'))).toBe(false);
    expect(read(f.repo, 'real')).toBe('r\n');
  });

  test('an ignored file the agent force-added, new to the target, is applied', async () => {
    const f = fixture();
    const w = f.agent('one');
    put(w, 'ignored/a', 'a\n');
    git(w, 'add', '-f', 'ignored/a');

    applied(await f.apply('one'));

    expect(read(f.repo, 'ignored/a')).toBe('a\n');
  });

  test.each(['all', 'part'])('commits of %s of it between two applies', async (how) => {
    const f = fixture();
    const one = f.agent('one');
    const two = f.agent('two');
    mark(one, 'mod.txt', 3, 'A1');
    put(one, 'new1', '1\n');
    mark(two, 'mod.txt', 20, 'A2');
    put(two, 'new2', '2\n');
    applied(await f.apply('one'));
    git(f.repo, 'add', how === 'all' ? '-A' : 'mod.txt');
    git(f.repo, 'commit', '-q', '-m', 'user');

    applied(await f.apply('two'));

    expect(read(f.repo, 'mod.txt')).toContain('line 3 A1');
    expect(read(f.repo, 'mod.txt')).toContain('line 20 A2');
    expect(read(f.repo, 'new2')).toBe('2\n');
  });

  test('a target with autocrlf keeps its line endings', async () => {
    const f = fixture();
    git(f.repo, 'config', 'core.autocrlf', 'true');
    rmSync(join(f.repo, 'mod.txt'));
    git(f.repo, 'checkout', '-q', '--', 'mod.txt');
    const w = f.agent('one');
    put(w, 'mod.txt', read(w, 'mod.txt').replace('line 3\r\n', 'line 3 A\r\n'));

    applied(await f.apply('one'));

    const lines = read(f.repo, 'mod.txt').split('\n').slice(0, -1);
    expect(lines.every((line) => line.endsWith('\r'))).toBe(true);
    expect(read(f.repo, 'mod.txt')).toContain('line 3 A\r\n');
  });

  test("hooks, signing and the user's config change nothing", async () => {
    const f = fixture();
    for (const [key, value] of [
      ['diff.noprefix', 'true'],
      ['diff.external', 'false'],
      ['color.ui', 'always'],
      ['apply.whitespace', 'error'],
      ['apply.ignoreWhitespace', 'change'],
      ['commit.gpgSign', 'true'],
      ['gpg.program', 'false'],
      ['add.ignoreErrors', 'true'],
      ['merge.ours.driver', 'true'],
    ] as const) {
      git(f.repo, 'config', key, value);
    }
    put(f.repo, '.git/info/attributes', 'mod.txt merge=ours\n');
    for (const hook of ['pre-commit', 'pre-rebase', 'post-index-change']) {
      put(f.repo, `.git/hooks/${hook}`, `#!/bin/sh\ntouch "${f.root}/hook-ran"\nexit 1\n`);
      chmodSync(join(f.repo, '.git/hooks', hook), 0o755);
    }
    const w = f.agent('one');
    mark(w, 'mod.txt', 30, 'AGENT  ');
    mark(f.repo, 'mod.txt', 3, 'USER');
    rmSync(join(f.root, 'hook-ran'), { force: true });

    applied(await f.apply('one'));

    expect(read(f.repo, 'mod.txt')).toContain('line 30 AGENT  \n');
    expect(read(f.repo, 'mod.txt')).toContain('line 3 USER');
    expect(existsSync(join(f.root, 'hook-ran'))).toBe(false);
  });

  // The index copy must not look newer than the original, or git trusts stale stat data.
  test('an edit made just after an index write is in the snapshot', async () => {
    const f = fixture();
    const reader = new Git(f.repo, f.env);
    for (let round = 0; round < 40; round += 1) {
      put(f.repo, 'mod.txt', `a${String(round).padStart(3, '0')}\n`);
      git(f.repo, 'add', 'mod.txt');
      put(f.repo, 'mod.txt', `b${String(round).padStart(3, '0')}\n`);
      const snapshot = await reader.snapshot();
      expect(git(f.repo, 'show', `${snapshot}:mod.txt`)).toBe(read(f.repo, 'mod.txt'));
    }
  });
});

describe('a conflict leaves the target untouched', () => {
  test.each([
    [
      'the same line',
      'mod.txt',
      (repo: string) => mark(repo, 'mod.txt', 10, 'USER'),
      (w: string) => mark(w, 'mod.txt', 10, 'AGENT'),
    ],
    [
      'the same untracked path',
      'same',
      (repo: string) => put(repo, 'same', 'user\n'),
      (w: string) => put(w, 'same', 'agent\n'),
    ],
  ])('on %s', async (_, path, user, agent) => {
    const f = fixture();
    const w = f.agent('one');
    agent(w);
    put(w, 'zz', '1\n');
    user(f.repo);
    const same = untouched(f.repo);

    const entry = await f.apply('one');

    expect(entry).toMatchObject({ state: 'blocked' });
    expect(blockOf(entry)).toMatchObject({ repo: f.repo, cause: 'conflict', files: [path] });
    expect(blockOf(entry).lines.join('\n')).toContain('CONFLICT');
    same();
    expect(f.store.workspace('shop').applies.locks()).toEqual([]);
    expect(applyRefs(f.repo)).toHaveLength(3);
  });

  test('when the conflict is sent back, resolved and applied again', async () => {
    const f = fixture();
    const w = f.agent('one');
    mark(w, 'mod.txt', 10, 'AGENT');
    put(w, 'ignored/dep', 'dep\n');
    mark(f.repo, 'mod.txt', 10, 'USER');
    const entry = (await f.apply('one'))!;
    const carnet = f.store.workspace('shop');

    await f.engine.handBack(entry.id);
    carnet.applies.move(entry.id, 'sent-back');
    carnet.agents.update(SESSION, 'one', { status: 'running' });

    expect(read(w, 'mod.txt')).toContain('<<<<<<<');
    expect(read(w, 'ignored/dep')).toBe('dep\n');
    put(w, 'mod.txt', numbered().replace('line 10\n', 'line 10 BOTH\n'));
    f.handIn('one');
    await f.engine.again(entry.id);
    applied(await f.engine.run(entry.id));
    expect(read(f.repo, 'mod.txt')).toContain('line 10 BOTH');
    expect(applyRefs(f.repo)).toHaveLength(3);
  });

  test('an ignored file of the user where the agent adds one', async () => {
    const f = fixture();
    put(f.repo, 'ignored/f', 'user\n');
    const w = f.agent('one');
    put(w, 'ignored/f', 'agent\n');
    git(w, 'add', '-f', 'ignored/f');
    const same = untouched(f.repo);

    const entry = await f.apply('one');

    expect(blockOf(entry)).toMatchObject({ cause: 'target', files: ['ignored/f'] });
    same();
    expect(applyRefs(f.repo)).toEqual([]);
  });
});

describe('the target refuses', () => {
  const refused = async (f: Fixture, said: RegExp) => {
    const same = untouched(f.repo);
    const entry = await f.apply('one');
    expect(entry).toMatchObject({ state: 'blocked' });
    expect(blockOf(entry).cause).toBe('target');
    expect(blockOf(entry).lines.join('\n')).toMatch(said);
    same();
    expect(f.store.workspace('shop').applies.locks()).toEqual([]);
    return entry!;
  };
  const oneAgent = () => {
    const f = fixture();
    mark(f.agent('one'), 'mod.txt', 3, 'A');
    return f;
  };

  test('with an unmerged index', async () => {
    const f = oneAgent();
    const blob = git(f.repo, 'rev-parse', 'HEAD:mod.txt').trim();
    const input = `0 ${'0'.repeat(40)}\tmod.txt\n100644 ${blob} 1\tmod.txt\n100644 ${blob} 2\tmod.txt\n`;
    put(f.root, 'unmerged', input);
    const { execSync } = await import('node:child_process');
    execSync(`git update-index --index-info < ${join(f.root, 'unmerged')}`, { cwd: f.repo });

    const entry = await refused(f, /unmerged/);

    expect(blockOf(entry).files).toEqual(['mod.txt']);
  });

  test('with a nested repo without a commit, and goes once retried after the fix', async () => {
    const f = oneAgent();
    git(f.repo, 'init', '-q', 'inner');
    put(f.repo, 'inner/f', 'x\n');

    const entry = await refused(f, /inner/);

    rmSync(join(f.repo, 'inner'), { recursive: true });
    await f.engine.again(entry.id);
    applied(await f.engine.run(entry.id));
  });

  test('when the agent made a nested repo', async () => {
    const f = fixture();
    const w = f.agent('one');
    git(w, 'init', '-q', 'inner');
    put(w, 'inner/f', 'x\n');
    git(join(w, 'inner'), 'add', '-A');
    git(join(w, 'inner'), 'commit', '-q', '-m', 'inner');

    await refused(f, /submodule or nested repo/);
  });

  test('with git older than 2.40', async () => {
    const f = oneAgent();
    f.wrapGit('case " $* " in *" --version "*) echo "git version 2.39.5"; exit 0;; esac');

    await refused(f, /2\.40 or later; found: git version 2\.39\.5/);
  });

  test('on any git error', async () => {
    const f = oneAgent();
    f.wrapGit('case " $* " in *" merge-tree "*) echo "fatal: broken" >&2; exit 128;; esac');

    await refused(f, /fatal: broken/);
  });

  test.each(['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'rebase-merge/head-name'])(
    'with an operation to finish (%s)',
    async (name) => {
      const f = oneAgent();
      put(f.repo, `.git/${name}`, git(f.repo, 'rev-parse', 'HEAD'));

      await refused(f, /git operation to finish/);
    },
  );

  test('when it is a sparse checkout', async () => {
    const f = oneAgent();
    git(f.repo, 'config', 'core.sparseCheckout', 'true');

    await refused(f, /sparse/);
  });

  test('when the starting commit is not known', async () => {
    const f = oneAgent();
    const carnet = f.store.workspace('shop');
    carnet.agents.setProviderData(carnet.agents.require(SESSION, 'one').id, {});

    await refused(f, /starts from is not known/);
  });
});

test('a target that changes between the snapshot and the write starts the apply again', async () => {
  const f = fixture();
  mark(f.agent('one'), 'mod.txt', 3, 'A');
  const once = join(f.root, 'once');
  f.wrapGit(
    `case " $* " in *" merge-tree "*) [ -e '${once}' ] || { touch '${once}'; echo late >> '${join(f.repo, 'mod.txt')}'; };; esac`,
  );

  applied(await f.apply('one'));

  expect(read(f.repo, 'mod.txt')).toContain('line 3 A');
  expect(read(f.repo, 'mod.txt')).toContain('late\n');
});

test('a target that never stops changing is given up, untouched by the apply', async () => {
  const f = fixture();
  mark(f.agent('one'), 'mod.txt', 3, 'A');
  f.wrapGit(`case " $* " in *" merge-tree "*) echo late >> '${join(f.repo, 'other.txt')}';; esac`);

  const entry = await f.apply('one');

  expect(blockOf(entry).lines).toEqual(['The target kept changing: tried 3 times']);
  expect(read(f.repo, 'mod.txt')).toBe(numbered());
  expect(applyRefs(f.repo)).toEqual([]);
});

test('an edit just before git apply, on a line it patches, is kept', async () => {
  const f = fixture();
  mark(f.agent('one'), 'mod.txt', 3, 'A');
  const once = join(f.root, 'once');
  f.wrapGit(
    `case " $* " in *" apply --whitespace"*) [ -e '${once}' ] || { touch '${once}'; sed -i 's/^line 3$/line 3 USER/' '${join(f.repo, 'mod.txt')}'; };; esac`,
  );

  const entry = await f.apply('one');

  // Tried again on the new state, where it now conflicts.
  expect(blockOf(entry).cause).toBe('conflict');
  expect(read(f.repo, 'mod.txt')).toBe(numbered().replace('line 3\n', 'line 3 USER\n'));
});

describe('a write that fails half-way is restored', () => {
  test.skipIf(process.getuid?.() === 0)('on a folder that cannot be written', async () => {
    const f = fixture();
    put(f.repo, 'ro/f', 'x\n');
    git(f.repo, 'add', '-A');
    git(f.repo, 'commit', '-q', '-m', 'ro');
    const w = f.agent('one');
    mark(w, 'mod.txt', 3, 'A');
    put(w, 'ro/f', 'y\n');
    rmSync(join(w, 'del.txt'));
    put(w, 'zz', 'n\n');
    mark(f.repo, 'user.txt', 3, 'USER');
    git(f.repo, 'add', 'user.txt');
    const same = untouched(f.repo);
    chmodSync(join(f.repo, 'ro'), 0o555);

    const entry = await f.apply('one').finally(() => chmodSync(join(f.repo, 'ro'), 0o755));

    expect(entry!.blocked).toHaveLength(1);
    expect(blockOf(entry).cause).toBe('target');
    same();
    expect(f.store.workspace('shop').applies.locks()).toEqual([]);
  });

  test('when git stops after writing a part', async () => {
    const f = fixture();
    const w = f.agent('one');
    mark(w, 'mod.txt', 3, 'A');
    mark(w, 'other.txt', 3, 'A');
    put(w, 'new', 'n\n');
    const same = untouched(f.repo);
    f.wrapGit(
      `case " $* " in *" apply --whitespace"*) if [ ! -e '${f.root}/once' ]; then touch '${f.root}/once'; "$REAL" "$@" --include=mod.txt --include=new; exit 1; fi;; esac`,
    );

    const entry = await f.apply('one');

    expect(blockOf(entry).cause).toBe('target');
    same();
  });
});

describe('apply.check', () => {
  test('runs in the repo after the write and lets it through', async () => {
    const f = fixture();
    mark(f.agent('one'), 'mod.txt', 3, 'A');
    f.check("grep -q 'line 3 A' mod.txt");

    applied(await f.apply('one'));
  });

  test('failing leaves the changes and blocks, then they can be taken back', async () => {
    const f = fixture();
    mark(f.agent('one'), 'mod.txt', 3, 'A');
    put(f.agent('two'), 'new', 'n\n');
    f.check('echo nope; exit 3');

    const entry = (await f.apply('one'))!;

    expect(entry.state).toBe('blocked');
    expect(blockOf(entry)).toMatchObject({ cause: 'check', files: ['mod.txt'] });
    expect(blockOf(entry).lines).toEqual(['apply.check `echo nope; exit 3` failed with 3', 'nope']);
    expect(read(f.repo, 'mod.txt')).toContain('line 3 A');
    const [other] = await f.queue('two');
    expect(await f.engine.run(other!.id)).toBeUndefined();

    mark(f.repo, 'mod.txt', 30, 'SINCE');
    expect(await f.engine.revert(entry.id)).toEqual({ done: true });
    expect(read(f.repo, 'mod.txt')).toBe(numbered().replace('line 30\n', 'line 30 SINCE\n'));
    expect(await f.engine.revert(entry.id)).toEqual({ done: true });
  });

  test('is stopped with the engine', async () => {
    const f = fixture();
    mark(f.agent('one'), 'mod.txt', 3, 'A');
    f.check(`touch '${f.root}/started'; sleep 60`);
    const running = f.apply('one');
    await vi.waitFor(() => expect(existsSync(join(f.root, 'started'))).toBe(true), LONG);

    await f.engine.stop();

    expect(blockOf(await running).lines[0]).toContain('stopped with the server');
  });
});

describe('two repos', () => {
  const two = () => {
    const f = fixture(['api', 'web']);
    const [api, web] = f.repos as [string, string];
    const w = f.agent('one', { also: [web] });
    mark(w, 'mod.txt', 3, 'API');
    mark(join(w, '..', 'one-0'), 'mod.txt', 3, 'WEB');
    return { f, api, web };
  };

  test('are locked and applied together', async () => {
    const { f, api, web } = two();
    const locked: string[][] = [];
    const engine = f.newEngine({
      changed: () =>
        locked.push(
          f.store
            .workspace('shop')
            .applies.locks()
            .map((lock) => lock.repo),
        ),
    });
    f.handIn('one');
    const [entry] = await engine.enqueue(SESSION, ['one']);

    applied(await engine.run(entry!.id));

    expect(locked).toContainEqual([api, web]);
    expect(read(api, 'mod.txt')).toContain('line 3 API');
    expect(read(web, 'mod.txt')).toContain('line 3 WEB');
  });

  test('or neither, when one conflicts', async () => {
    const { f, api, web } = two();
    mark(web, 'mod.txt', 3, 'USER');
    const same = [untouched(api), untouched(web)];

    const entry = await f.apply('one');

    expect(entry!.blocked!.map(({ repo, cause }) => [repo, cause])).toEqual([[web, 'conflict']]);
    for (const check of same) check();
  });

  test('or neither, when the second write fails', async () => {
    const { f, api, web } = two();
    f.wrapGit(
      `case " $* " in *" apply --whitespace"*) case "$PWD" in '${web}') exit 1;; esac;; esac`,
    );
    const same = [untouched(api), untouched(web)];

    const entry = await f.apply('one');

    expect(blockOf(entry)).toMatchObject({ repo: web, cause: 'target' });
    for (const check of same) check();
  });
});

test('an apply with nothing to write ends cleanly', async () => {
  const f = fixture();
  f.agent('one');
  f.check('exit 1');
  const same = untouched(f.repo);

  const entry = applied(await f.apply('one'));

  expect(entry.repos).toEqual([{ repo: f.repo, files: [] }]);
  same();
});

describe('a revert', () => {
  const apply = async (f: Fixture, name: string, change: (w: string) => void) => {
    change(f.agent(name));
    return applied(await f.apply(name)).id;
  };

  test('takes back the middle one of a stack and keeps the others', async () => {
    const f = fixture();
    await apply(f, 'one', (w) => mark(w, 'mod.txt', 3, 'A1'));
    const middle = await apply(f, 'two', (w) => {
      mark(w, 'mod.txt', 20, 'A2');
      rmSync(join(w, 'del.txt'));
      chmodSync(join(w, 'run.sh'), 0o755);
      put(w, 'bin.dat', Buffer.from([0, 7]));
      git(w, 'mv', 'old.txt', 'new.txt');
    });
    await apply(f, 'three', (w) => mark(w, 'mod.txt', 37, 'A3'));
    mark(f.repo, 'mod.txt', 22, 'NEARBY');
    const index = indexBytes(f.repo);

    expect(await f.engine.revert(middle)).toEqual({ done: true });

    expect(read(f.repo, 'mod.txt').match(/ (A\d|NEARBY)/g)).toEqual([' A1', ' NEARBY', ' A3']);
    expect(files(f.repo)['run.sh']).toBe('echo hi\n');
    expect(existsSync(join(f.repo, 'del.txt'))).toBe(true);
    expect(existsSync(join(f.repo, 'old.txt'))).toBe(true);
    expect(existsSync(join(f.repo, 'new.txt'))).toBe(false);
    expect(indexBytes(f.repo).equals(index)).toBe(true);
  });

  test.each([
    [
      'the same line rewritten later',
      (w: string) => mark(w, 'mod.txt', 20, 'A1'),
      (repo: string) => mark(repo, 'mod.txt', 20, 'LATER'),
    ],
    [
      'an added file edited since',
      (w: string) => put(w, 'new1', '1\n'),
      (repo: string) => put(repo, 'new1', '1\n2\n'),
    ],
  ])('is refused with %s', async (_, change, later) => {
    const f = fixture();
    const id = await apply(f, 'one', change);
    later(f.repo);
    const same = untouched(f.repo);

    expect(await f.engine.revert(id)).toMatchObject({
      done: false,
      blocked: [{ cause: 'conflict' }],
    });

    same();
  });

  test('never takes back the wrong copy of a repeated block', async () => {
    const f = fixture();
    const block = (value: string) => `open\nx\ny\nvalue ${value}\nz\nw\nclose\n`;
    const text = (first: string, second: string) =>
      `head\n${block(first)}${numbered()}${block(second)}${numbered()}`;
    put(f.repo, 'r.txt', text('a', 'b'));
    git(f.repo, 'add', '-A');
    git(f.repo, 'commit', '-q', '-m', 'repeated');
    const id = await apply(f, 'one', (w) => put(w, 'r.txt', text('b', 'b')));
    put(f.repo, 'r.txt', text('c', 'b'));

    expect(await f.engine.revert(id)).toMatchObject({ done: false });

    expect(read(f.repo, 'r.txt')).toBe(text('c', 'b'));
  });
});

test('nothing is queued for an agent whose work does not go into the checkout', async () => {
  const f = fixture();
  f.store.workspace('shop').agents.start(SESSION, { name: 'reader', kind: 'research', task: 't' });

  await expect(f.engine.enqueue(SESSION, ['reader'])).rejects.toMatchObject({
    code: 'APPLY_STATE',
  });
});

test('an agent put back to work is not applied', async () => {
  const f = fixture();
  mark(f.agent('one'), 'mod.txt', 3, 'A');
  const [entry] = await f.queue('one');
  f.store.workspace('shop').agents.update(SESSION, 'one', { status: 'running' });

  expect(await f.engine.run(entry!.id)).toBeUndefined();

  expect(read(f.repo, 'mod.txt')).toBe(numbered());
});

test('the index copy is never dated after the original', async () => {
  const { copyKeepingTime, writeFile } = await import('@rucher/system');
  const f = fixture();
  const source = join(f.root, 'source');
  writeFile(source, 'x');
  utimesSync(source, 1_700_000_000.9, 1_700_000_000.9);

  copyKeepingTime(source, join(f.root, 'copy'));

  expect(statSync(join(f.root, 'copy')).mtimeMs).toBe(1_700_000_000_000);
});

test('a lock left before any write queues the apply again at start', async () => {
  const f = fixture();
  mark(f.agent('one'), 'mod.txt', 3, 'A');
  const [entry] = await f.queue('one');
  const carnet = f.store.workspace('shop');
  carnet.applies.lock({ repos: [f.repo], operation: 'apply', applyId: entry!.id });
  expect(await f.engine.run(entry!.id)).toBeUndefined();

  await f.newEngine().recover();

  expect(carnet.applies.locks()).toEqual([]);
  applied(await f.engine.run(entry!.id));
});

/** A git that edits one line of a file of the target just before, or just after, the first apply. */
const editAround = (f: Fixture, when: 'before' | 'after', path: string) => {
  const edit = `sed -i 's/^line 30$/line 30 USER/' '${join(f.repo, path)}'`;
  const apply = when === 'before' ? `${edit}; "$REAL" "$@"` : `"$REAL" "$@"; ${edit}`;
  f.wrapGit(
    `case " $* " in *" apply --whitespace"*) if [ ! -e '${f.root}/once' ]; then touch '${f.root}/once'; ${apply}; exit 0; fi;; esac`,
  );
};

describe('a write that cannot be taken back entirely', () => {
  const blockedByUser = async (when: 'before' | 'after', paths: string[]) => {
    const f = fixture();
    const w = f.agent('one');
    for (const path of paths) mark(w, path, 3, 'A');
    mark(f.agent('two'), 'user.txt', 3, 'B');
    editAround(f, when, 'mod.txt');
    const entry = (await f.apply('one'))!;
    return { f, entry };
  };

  test.each(['before', 'after'] as const)(
    'blocks with cause check when the only patched file is edited just %s the write',
    async (when) => {
      const { f, entry } = await blockedByUser(when, ['mod.txt']);

      expect(entry.blocked!.map(({ cause, files }) => [cause, files])).toEqual([
        ['check', ['mod.txt']],
      ]);
      expect(read(f.repo, 'mod.txt')).toContain('line 3 A');
    },
  );

  test('cannot be tried again, keeps its refs, and can be reverted', async () => {
    const { f, entry } = await blockedByUser('after', ['mod.txt', 'other.txt']);

    expect(entry.blocked!.map(({ cause }) => cause)).toEqual(['check']);
    await expect(f.engine.again(entry.id)).rejects.toMatchObject({ code: 'APPLY_STATE' });
    expect(applyRefs(f.repo)).toHaveLength(3);
    const [other] = await f.queue('two');
    expect(await f.engine.run(other!.id)).toBeUndefined();

    expect(await f.engine.revert(entry.id)).toEqual({ done: true });

    expect(read(f.repo, 'mod.txt')).toBe(numbered().replace('line 30\n', 'line 30 USER\n'));
    expect(read(f.repo, 'other.txt')).toBe(numbered());
  });
});

describe('a revert left half way', () => {
  const halfWay = async () => {
    const f = fixture();
    const w = f.agent('one');
    mark(w, 'mod.txt', 3, 'A');
    mark(w, 'other.txt', 3, 'A');
    const { id } = applied(await f.apply('one'));
    mark(f.agent('two'), 'user.txt', 3, 'B');
    editAround(f, 'after', 'mod.txt');

    const result = await f.engine.revert(id);

    expect(result).toMatchObject({ done: false, blocked: [{ cause: 'check' }] });
    return { f, id, carnet: f.store.workspace('shop') };
  };

  test('keeps the repo locked, and the next revert finishes it', async () => {
    const { f, id, carnet } = await halfWay();
    expect(carnet.applies.locks()).toMatchObject([{ operation: 'unapply', applyId: id }]);
    const [other] = await f.queue('two');
    expect(await f.engine.run(other!.id)).toBeUndefined();

    expect(await f.engine.revert(id)).toEqual({ done: true });

    expect(read(f.repo, 'mod.txt')).toBe(numbered().replace('line 30\n', 'line 30 USER\n'));
    expect(read(f.repo, 'other.txt')).toBe(numbered());
    expect(carnet.applies.locks()).toEqual([]);
    expect(applyRefs(f.repo)).toHaveLength(3);
    applied(await f.engine.run(other!.id));
  });

  test('stays locked over a restart while files are left', async () => {
    const { f, id, carnet } = await halfWay();

    await f.newEngine().recover();

    expect(carnet.applies.locks()).toMatchObject([{ operation: 'unapply', applyId: id }]);
  });
});

test.each(['MERGE_HEAD', 'rebase-merge/head-name'])(
  'a revert waits for an operation to finish (%s)',
  async (name) => {
    const f = fixture();
    mark(f.agent('one'), 'mod.txt', 3, 'A');
    const { id } = applied(await f.apply('one'));
    put(f.repo, `.git/${name}`, git(f.repo, 'rev-parse', 'HEAD'));
    const same = untouched(f.repo);

    const result = await f.engine.revert(id);

    expect(result).toMatchObject({ done: false, blocked: [{ cause: 'target' }] });
    same();
    expect(f.store.workspace('shop').applies.locks()).toEqual([]);
  },
);

test('a file the user cuts short, so the patch is refused, is not put back', async () => {
  const f = fixture();
  mark(f.agent('one'), 'mod.txt', 30, 'A');
  const cut = numbered().split('\n').slice(0, 20).join('\n') + '\n';
  put(f.root, 'cut', cut);
  f.wrapGit(
    `case " $* " in *" apply --check"*) [ -e '${f.root}/once' ] || { touch '${f.root}/once'; cp '${f.root}/cut' '${join(f.repo, 'mod.txt')}'; };; esac`,
  );

  const entry = await f.apply('one');

  expect(blockOf(entry).cause).toBe('conflict');
  expect(read(f.repo, 'mod.txt')).toBe(cut);
});
