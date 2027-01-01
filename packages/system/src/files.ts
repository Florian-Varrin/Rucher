import {
  chmodSync,
  appendFileSync,
  closeSync,
  constants,
  copyFileSync,
  type CopySyncOptions,
  cpSync,
  type Dirent,
  existsSync,
  fstatSync,
  lstatSync,
  type MakeDirectoryOptions,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmdirSync,
  type RmOptions,
  rmSync,
  type Stats,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export function readFile(path: string): string {
  return readFileSync(path, 'utf8');
}

/**
 * A file someone else may have put there: no link is followed, nothing but a plain file is read,
 * and none over `bytes`. Undefined when it is not one.
 */
export function readUntrusted(path: string, bytes: number): string | undefined {
  let fd: number;
  try {
    // Without O_NONBLOCK, opening a pipe waits for its writer. Windows has neither flag, and an
    // undefined one counts for nothing here.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const stats = fstatSync(fd);
    return stats.isFile() && stats.size <= bytes ? readFileSync(fd, 'utf8') : undefined;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

export function removeFile(path: string): void {
  rmSync(path, { force: true });
}

// A reader never sees a half-written file: a watcher reloading it mid-write would read it as invalid.
export function writeFileAtomic(path: string, text: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  // A file that is replaced keeps its permissions, unless a mode is given.
  const kept = mode ?? statSync(path, { throwIfNoEntry: false })?.mode;
  try {
    writeFileSync(temporary, text, kept === undefined ? {} : { mode: kept });
    if (kept !== undefined) chmodSync(temporary, kept);
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export function exists(path: string): boolean {
  return existsSync(path);
}

export function lstat(path: string): Stats {
  return lstatSync(path);
}

// Undefined for a missing path. A link is followed.
export function stat(path: string): Stats | undefined {
  return statSync(path, { throwIfNoEntry: false });
}

export function chmod(path: string, mode: number): void {
  chmodSync(path, mode);
}

export function mkdir(path: string, options?: MakeDirectoryOptions): void {
  mkdirSync(path, options);
}

export function removeEmptyFolder(path: string): void {
  try {
    rmdirSync(path);
  } catch {
    // Absent, not empty or not a folder: it stays.
  }
}

export function readdir(path: string): string[] {
  return readdirSync(path);
}

export function readdirEntries(path: string): Dirent[] {
  return readdirSync(path, { withFileTypes: true });
}

export function writeFile(path: string, content: string | Uint8Array): void {
  writeFileSync(path, content);
}

export function rename(from: string, to: string): void {
  renameSync(from, to);
}

export function cp(from: string, to: string, options?: CopySyncOptions): void {
  cpSync(from, to, options);
}

export function rm(path: string, options?: RmOptions): void {
  rmSync(path, options);
}

export function readStartBytes(path: string, bytes: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(bytes);
    const read = readSync(fd, buffer, 0, bytes, 0);
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

export function readStart(path: string, bytes: number): string {
  return readStartBytes(path, bytes).toString('utf8');
}

export function appendFile(path: string, text: string): void {
  appendFileSync(path, text);
}

export function copyFile(source: string, destination: string): void {
  copyFileSync(source, destination);
}

export function readBytes(path: string): Buffer {
  return readFileSync(path);
}

export function temporaryFolder(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

// The copy is never dated after the original: the time is cut to the second.
export function copyKeepingTime(source: string, destination: string): void {
  const { atime, mtimeMs } = statSync(source);
  copyFileSync(source, destination);
  utimesSync(destination, atime, Math.floor(mtimeMs / 1000));
}
