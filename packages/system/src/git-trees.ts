import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { git } from './run.ts';

export type GitTreeKind = 'worktree' | 'orphan' | 'clone';

export interface GitTree {
  path: string;
  kind: GitTreeKind;
  // The repo a linked worktree belongs to.
  repo?: string | undefined;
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

export function repairWorktree(path: string): void {
  git(path, ['worktree', 'repair']);
}
