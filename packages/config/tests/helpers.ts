import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function tempDirectory(prefix = 'config-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** A fresh user config folder, as the Rucher config folder would be. */
export function userFolder(): string {
  return tempDirectory('rucher-config-');
}
