import { RucherError } from '@rucher/protocol';
import type { DocumentFiles } from '@rucher/carnet';
import { exists, readStart, realPathStrict, stat } from '@rucher/system';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';

// The heading sits near the top; documents can be large and are read at every session start.
const HEADING_BYTES = 8192;

function firstHeading(path: string): string | null {
  try {
    const heading = /^#\s+(.+)$/m.exec(readStart(path, HEADING_BYTES));
    return heading?.[1]?.trim() || null;
  } catch {
    return null;
  }
}

function documentPath(path: string, cwd = process.cwd(), runDirectory?: string): string {
  const absolute = resolve(cwd, path);
  if (!exists(absolute) || !stat(absolute)?.isFile()) {
    throw new RucherError('INVALID_REFERENCE', `No file ${absolute}`);
  }
  if (extname(absolute).toLowerCase() !== '.md') {
    throw new RucherError('INVALID_REFERENCE', `A reference is a markdown file, not ${absolute}`);
  }
  // One spelling per file, so adding it again finds its row. Under the run directory it is that
  // directory's spelling, the string a rename or merge rewrites.
  return runDirectory ? underRunDirectory(absolute, runDirectory) : realPathStrict(absolute);
}

function pathKeys(idOrPath: string, runDirectory?: string): string[] {
  const absolute = resolve(idOrPath);
  const keys = [absolute];
  try {
    const real = realPathStrict(absolute);
    if (real !== absolute) keys.push(real);
    if (runDirectory) keys.push(underRunDirectory(absolute, runDirectory));
  } catch {
    // The file is gone: the stored spelling is still one of the keys above.
  }
  return [...new Set(keys)];
}

export function underRunDirectory(absolute: string, runDirectory: string): string {
  try {
    const real = realPathStrict(absolute);
    const rest = relative(realPathStrict(runDirectory), real);
    if (rest.startsWith('..') || isAbsolute(rest)) return real;
    return rest === '' ? runDirectory : join(runDirectory, rest);
  } catch {
    return absolute;
  }
}

export function realPathOf(path: string): string | undefined {
  try {
    return realPathStrict(path);
  } catch {
    return undefined;
  }
}

export const DISK_DOCUMENTS: DocumentFiles = {
  documentPath,
  pathKeys,
  size: (path) => stat(path)?.size,
  heading: firstHeading,
};
