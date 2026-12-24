import {
  type CopySyncOptions,
  cpSync,
  type Dirent,
  existsSync,
  lstatSync,
  type MakeDirectoryOptions,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  type RmOptions,
  rmSync,
  type Stats,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

export function readFile(path: string): string {
  return readFileSync(path, 'utf8');
}

export function removeFile(path: string): void {
  rmSync(path, { force: true });
}

// A reader never sees a half-written file: a watcher reloading it mid-write would read it as invalid.
export function writeFileAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
}

export function exists(path: string): boolean {
  return existsSync(path);
}

export function lstat(path: string): Stats {
  return lstatSync(path);
}

export function stat(path: string): Stats | undefined {
  return statSync(path, { throwIfNoEntry: false });
}

export function mkdir(path: string, options?: MakeDirectoryOptions): void {
  mkdirSync(path, options);
}

export function readdir(path: string): string[] {
  return readdirSync(path);
}

export function readdirEntries(path: string): Dirent[] {
  return readdirSync(path, { withFileTypes: true });
}

export function writeFile(path: string, text: string): void {
  writeFileSync(path, text);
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
