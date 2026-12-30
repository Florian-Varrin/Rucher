import { RucherError } from '@rucher/protocol';
import type { DocumentFiles } from '@rucher/carnet';
import { exists, readStart, readStartBytes, realPathStrict, stat } from '@rucher/system';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';

// A binary file shows early.
const SNIFF_BYTES = 65536;

function isMarkdown(path: string): boolean {
  return extname(path).toLowerCase() === '.md';
}

/** Why a file cannot be a reference; markdown is taken in any encoding. */
export function textProblem(path: string): string | undefined {
  try {
    const bytes = readStartBytes(path, SNIFF_BYTES);
    if (isMarkdown(path)) return undefined;
    if (!bytes.includes(0)) {
      // Streaming leaves a character cut at the end alone.
      new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
      return undefined;
    }
  } catch (error) {
    if (!(error instanceof TypeError)) return `Cannot read ${path}`;
  }
  return `A reference is a UTF-8 text file, and ${path} is binary or in another encoding`;
}

// The heading sits near the top; documents can be large and are read at every session start.
const HEADING_BYTES = 8192;

function title(path: string): string | null {
  if (!isMarkdown(path)) return basename(path);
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
  const problem = textProblem(absolute);
  if (problem) throw new RucherError('INVALID_REFERENCE', problem);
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
  heading: title,
};
