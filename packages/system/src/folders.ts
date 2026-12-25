import { existsSync, lstatSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';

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
