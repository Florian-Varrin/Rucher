import { existsSync, lstatSync, realpathSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

export function strictlyInside(path: string, folder: string): boolean {
  const rest = relative(folder, path);
  return rest !== '' && !rest.startsWith('..') && !isAbsolute(rest);
}

export function realPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : resolve(path);
}

// Unlike realPath, throws when the path cannot be resolved.
export function realPathStrict(path: string): string {
  return realpathSync(path);
}

export { homedir, tmpdir };

// A link is not followed: one to a file is refused too.
export function plainFileOrAbsent(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

export function isPlainFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

export function expandHome(path: string, env: NodeJS.ProcessEnv = process.env): string {
  if (path !== '~' && !path.startsWith('~/')) return path;
  return join(env.HOME || homedir(), path.slice(1));
}

// Refuses anything outside root, so a bad path can never reach a repo or the human's files.
export function removeInside(root: string, path: string): boolean {
  const resolved = resolve(path);
  if (!strictlyInside(resolved, root) || !existsSync(resolved)) return false;
  rmSync(resolved, { recursive: true, force: true });
  return true;
}

const isDirectory = (path: string): boolean => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Removes a folder that sits right in root, unless a link stands for either of them. */
export async function removeFolderIn(root: string, path: string): Promise<void> {
  if (dirname(resolve(path)) !== resolve(root) || !isDirectory(root) || !isDirectory(path)) return;
  await rm(path, { recursive: true, force: true });
}
