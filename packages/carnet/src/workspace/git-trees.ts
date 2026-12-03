import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { CarnetError } from '../errors.ts';
import { shellQuote, type UndoList } from './undo.ts';

export type GitTreeKind = 'worktree' | 'orphan' | 'clone';

export interface GitTree {
  path: string;
  kind: GitTreeKind;
  // The repo a linked worktree belongs to.
  repo?: string | undefined;
}

export interface GitTreeHolder {
  session: string;
  name: string;
}

export interface TreeMove extends GitTree {
  to: string;
  holders: GitTreeHolder[];
}

function adminFolder(tree: string): string | undefined {
  const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(tree, '.git'), 'utf8'));
  if (!match?.[1]) return undefined;
  const admin = match[1].trim();
  return isAbsolute(admin) ? admin : resolve(tree, admin);
}

function classify(tree: string): GitTree {
  if (lstatSync(join(tree, '.git')).isDirectory()) return { path: tree, kind: 'clone' };
  const admin = adminFolder(tree);
  if (!admin || !existsSync(admin)) return { path: tree, kind: 'orphan' };
  const common = join(admin, 'commondir');
  const gitDirectory = existsSync(common)
    ? resolve(admin, readFileSync(common, 'utf8').trim())
    : dirname(dirname(admin));
  return { path: tree, kind: 'worktree', repo: dirname(gitDirectory) };
}

// A folder holding a .git entry moves as one unit: its files are never listed one by one.
export function findGitTrees(root: string, skip: readonly string[] = []): GitTree[] {
  const trees: GitTree[] = [];
  const visit = (folder: string) => {
    if (!existsSync(folder)) return;
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name);
      if (skip.includes(relative(root, path))) continue;
      if (!lstatSync(path).isDirectory()) continue;
      if (existsSync(join(path, '.git'))) trees.push(classify(path));
      else visit(path);
    }
  };
  visit(root);
  return trees;
}

export function treeHolders(db: DatabaseSync, path: string): GitTreeHolder[] {
  return db
    .prepare(
      `SELECT session, name FROM agents WHERE status != 'closed' AND worktree = ?
       ORDER BY session, name`,
    )
    .all(path) as unknown as GitTreeHolder[];
}

export function repairWorktree(path: string): void {
  try {
    execFileSync('git', ['-C', path, 'worktree', 'repair'], { stdio: 'pipe', timeout: 30_000 });
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString().trim();
    throw new CarnetError(
      'WORKSPACE_RELOCATE_FAILED',
      `git worktree repair failed in ${path}${stderr ? `: ${stderr}` : ''}`,
    );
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
      for (const tree of linked) repairWorktree(tree.path);
    },
  });
  for (const tree of linked) repairWorktree(at(move.to, tree));
}
