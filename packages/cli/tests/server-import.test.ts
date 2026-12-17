import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vite-plus/test';

// The lint cannot tell import() from a static import: hooks must never load the Agent SDK.
const SOURCES = fileURLToPath(new URL('../src/', import.meta.url));
const STATIC_IMPORT =
  /^\s*(import|export)\s(?!type\s)[^;]*?\bfrom\s+['"]@rucher\/server['"]|^\s*import\s+['"]@rucher\/server['"]/m;

test('the CLI loads @rucher/server only through import()', () => {
  const offenders = readdirSync(SOURCES, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .filter((file) => STATIC_IMPORT.test(readFileSync(join(SOURCES, file), 'utf8')));
  expect(offenders).toEqual([]);
});
