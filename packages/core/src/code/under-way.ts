import { exists, git, readdir, readFile, removeEmptyFolder } from '@rucher/system';
import { dirname, join, resolve } from 'node:path';

// The file of each that names the branch, which git keeps from other folders meanwhile.
const BRANCH_FILES = [
  ['rebase', 'rebase-merge/head-name'],
  ['rebase', 'rebase-apply/head-name'],
  ['bisect', 'BISECT_START'],
] as const;
// The autostash, and where a rebase started.
const REBASE_COMMITS = ['autostash', 'orig-head'].flatMap((file) => [
  `rebase-merge/${file}`,
  `rebase-apply/${file}`,
]);
// What git writes in place of a branch for a bisect started from a detached HEAD.
const COMMIT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** A rebase or a bisect left unfinished in a folder, whatever its HEAD is now. */
export interface UnderWay {
  operation: 'rebase' | 'bisect';
  // None when it started from a detached HEAD.
  branch: string | undefined;
  // What git keeps for that folder: its own git directory.
  record: string;
}

const firstLine = (file: string) => (exists(file) ? readFile(file).trim() : '');

function readUnderWay(record: string): UnderWay | undefined {
  for (const [operation, file] of BRANCH_FILES) {
    const named = firstLine(join(record, file));
    if (!named) continue;
    let branch: string | undefined = COMMIT_ID.test(named) ? undefined : named;
    if (operation === 'rebase') branch = /^refs\/heads\/(.+)/.exec(named)?.[1];
    return { operation, branch, record };
  }
  return undefined;
}

export function underWayIn(folder: string): UnderWay | undefined {
  return readUnderWay(git(folder, ['rev-parse', '--absolute-git-dir']).trim());
}

/** What is under way in the folders of a repo, gone ones included, by folder path. */
export function underWays(repo: string): (path: string, main: boolean) => UnderWay | undefined {
  const common = git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  const linked = join(common, 'worktrees');
  const records = new Map<string, string>();
  for (const name of exists(linked) ? readdir(linked) : []) {
    const record = join(linked, name);
    const link = firstLine(join(record, 'gitdir'));
    if (link) records.set(dirname(resolve(record, link)), record);
  }
  return (path, main) => {
    // The main folder has no record of its own: the repo's git directory is.
    const record = main ? common : records.get(resolve(path));
    return record ? readUnderWay(record) : undefined;
  };
}

// A folder made again without its `.git` is no longer the one git knows.
export const present = (folder: string) => exists(join(folder, '.git'));

export const middleOf = ({ operation, branch }: UnderWay) =>
  `in the middle of a ${operation}${branch ? ` of ${branch}` : ''}`;

export function midway(folder: string, underWay: UnderWay): string {
  const end =
    underWay.operation === 'rebase'
      ? 'finish or abort the rebase there'
      : 'run git bisect reset there';
  return `${folder} is ${middleOf(underWay)}: ${end}`;
}

// The commits this record alone may be holding: in no branch.
function loneCommits(repo: string, record: string): string[] {
  const own = (args: string[]) => git(repo, ['--git-dir', record, ...args]).split('\n');
  const held = [
    ...own(['rev-parse', '--verify', 'HEAD']),
    ...own([
      'for-each-ref',
      '--format=%(objectname)',
      'refs/worktree',
      'refs/bisect',
      'refs/rewritten',
    ]),
    ...REBASE_COMMITS.map((name) => firstLine(join(record, name))),
    ...[firstLine(join(record, 'BISECT_START'))].filter((line) => COMMIT_ID.test(line)),
  ];
  return [...new Set(held.filter(Boolean))].filter((commit) =>
    git(repo, ['rev-list', '-n1', commit, '--not', '--branches']).trim(),
  );
}

/** Why the record of a folder gone midway must stay; undefined when dropping it loses nothing. */
export function goneKept(repo: string, path: string, underWay: UnderWay): string | undefined {
  const midst = middleOf(underWay);
  const lone = loneCommits(repo, underWay.record).map((commit) => commit.slice(0, 8));
  if (lone.length) {
    const [which, each, commit] =
      lone.length === 1
        ? [`commit ${lone[0]} is`, 'it', lone[0]]
        : [`commits ${lone.join(', ')} are`, 'each', '<commit>'];
    return `${path} is gone ${midst}, and ${which} in no branch: make a branch of ${each} (git -C ${repo} branch <name> ${commit}), then launch, apply or clean again`;
  }
  if (exists(path) && readdir(path).length) {
    return `${path} has lost its .git ${midst}: delete or move that folder, then launch, apply or clean again`;
  }
  return undefined;
}

// This record alone, never a prune of them all.
export function dropRecord(repo: string, path: string): void {
  removeEmptyFolder(path);
  git(repo, ['worktree', 'remove', path]);
}
