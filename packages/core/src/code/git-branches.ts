import { git } from '@rucher/system';

export function currentBranch(path: string): string | undefined {
  try {
    return git(path, ['branch', '--show-current']).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** The branch of the main checkout, the first worktree listed; none when it is detached. */
export function mainCheckoutBranch(porcelain: string): string | undefined {
  const first = porcelain.split(/\n\n+/).find((block) => block.startsWith('worktree '));
  const line = first?.split('\n').find((entry) => entry.startsWith('branch refs/heads/'));
  return line?.slice('branch refs/heads/'.length) || undefined;
}

export function mainBranch(worktree: string): string | undefined {
  try {
    return mainCheckoutBranch(git(worktree, ['worktree', 'list', '--porcelain']));
  } catch {
    return undefined;
  }
}
