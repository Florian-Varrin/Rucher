import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const SESSION = '0360889d-99c7-4c8f-8447-50ce30696e5a';

export function tempDirectory(prefix = 'harness-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}
