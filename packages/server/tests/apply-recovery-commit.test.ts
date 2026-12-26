import { existsSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  applyRefs,
  files,
  git,
  indexBytes,
  SESSION,
  status,
} from '../../core/tests/apply-fixture.ts';
import {
  AFTER,
  at,
  disposeFixtures,
  KILL,
  runKilled,
  second,
  serverStart,
  stacked,
} from './apply-recovery-fixture.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 30_000 });

afterEach(disposeFixtures);

test.each([
  ['before the first commit', at(' commit -q -F ', KILL)],
  ['after the first commit', at(' commit -q -F ', AFTER)],
  ['after the last commit, not yet recorded', at(' commit -q -F ', second(AFTER))],
])('a commit killed %s is taken back', async (_, script) => {
  const { f, before, carnet } = await stacked();
  runKilled(f, script, 'commit', SESSION);
  expect(carnet.applies.locks()).toMatchObject([{ operation: 'commit' }]);

  await serverStart(f);

  expect(git(f.repo, 'rev-parse', 'HEAD')).toBe(before.head);
  expect(files(f.repo)).toEqual(before.files);
  expect(indexBytes(f.repo).equals(before.index)).toBe(true);
  expect(status(f.repo)).toBe(before.status);
  expect(carnet.applies.locks()).toEqual([]);
  expect(carnet.applies.repo(f.repo).stack.map((entry) => entry.agent)).toEqual(['one', 'two']);
});

test.each([
  [
    'before what is staged follows',
    at(' update-index -z --index-info ', `[ -n "$GIT_INDEX_FILE" ] || { ${KILL}; }`),
  ],
  [
    'once what is staged follows',
    at(' update-index -z --index-info ', `[ -n "$GIT_INDEX_FILE" ] || { ${AFTER}; }`),
  ],
  ['before a worktree goes', at(' worktree remove ', KILL)],
  ['between a worktree and its branch', at(' worktree remove ', AFTER)],
  ['between two agents', at(' worktree remove ', second(KILL))],
  ['before the refs are dropped', at(' update-ref -d ', KILL)],
  ['while the refs are dropped', at(' update-ref -d ', second(AFTER))],
])('a commit killed %s is finished', async (_, script) => {
  const { f, before, carnet, worktrees } = await stacked();
  runKilled(f, script, 'commit', SESSION);

  await serverStart(f);

  expect(git(f.repo, 'log', '--format=%s')).toBe('two work\none work\nbase\n');
  expect(files(f.repo)).toEqual(before.files);
  expect(git(f.repo, 'diff', '--cached')).toBe(before.staged);
  expect(status(f.repo)).toBe('MM user.txt\n');
  expect(carnet.applies.locks()).toEqual([]);
  expect(carnet.applies.repo(f.repo).stack).toEqual([]);
  expect(applyRefs(f.repo)).toEqual([]);
  expect(carnet.agents.list(SESSION, { includeClosed: false })).toEqual([]);
  expect(worktrees.filter((path) => existsSync(path))).toEqual([]);
  expect(git(f.repo, 'branch', '--format=%(refname:short)')).toBe('main\n');
});
