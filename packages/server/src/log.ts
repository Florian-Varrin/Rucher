import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

export const LOG_MAX_BYTES = 5 * 1024 * 1024;

export interface Log {
  path: string;
  write(line: string): void;
}

// One previous file is kept: server.log.1.
export function createLog(path: string, maxBytes = LOG_MAX_BYTES): Log {
  mkdirSync(dirname(path), { recursive: true });
  return {
    path,
    write(line) {
      try {
        if (statSync(path).size >= maxBytes) renameSync(path, `${path}.1`);
      } catch {
        // No log yet.
      }
      appendFileSync(path, `${new Date().toISOString()} ${line}\n`);
    },
  };
}
