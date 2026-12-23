import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
