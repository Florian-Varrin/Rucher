import { RucherError } from '@rucher/protocol';
import { renameSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { join, relative } from 'node:path';
import { type GitTree, repairWorktree } from '@rucher/system';
import { shellQuote, type UndoList } from '../workspace/undo.ts';

export interface GitTreeHolder {
  session: string;
  name: string;
}

export interface TreeMove extends GitTree {
  to: string;
  holders: GitTreeHolder[];
}

export function treeHolders(db: DatabaseSync, path: string): GitTreeHolder[] {
  return db
    .prepare(
      `SELECT session, name FROM agents WHERE status != 'closed' AND worktree = ?
       ORDER BY session, name`,
    )
    .all(path) as unknown as GitTreeHolder[];
}

function repairOrFail(path: string): void {
  try {
    repairWorktree(path);
  } catch (error) {
    throw new RucherError('WORKSPACE_RELOCATE_FAILED', (error as Error).message);
  }
}

function repairCommand(path: string): string {
  return `git -C ${shellQuote(path)} worktree repair`;
}

// The repo's admin folder names the worktree by absolute path, so a moved worktree is repaired
// from its new place, and undone by moving back then repairing there.
export function moveWithTrees(
  undo: UndoList,
  move: { from: string; to: string },
  trees: readonly GitTree[],
): void {
  const linked = trees.filter((tree) => tree.kind === 'worktree');
  const at = (base: string, tree: GitTree) => join(base, relative(move.from, tree.path));
  renameSync(move.from, move.to);
  undo.push({
    command: [
      `mv ${shellQuote(move.to)} ${shellQuote(move.from)}`,
      ...linked.map((tree) => repairCommand(tree.path)),
    ].join(' && '),
    run: () => {
      renameSync(move.to, move.from);
      for (const tree of linked) repairOrFail(tree.path);
    },
  });
  for (const tree of linked) repairOrFail(at(move.to, tree));
}
