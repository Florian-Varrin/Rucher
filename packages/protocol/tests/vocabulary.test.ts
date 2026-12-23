import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vite-plus/test';
import { METHODS } from '../src/index.ts';

const PACKAGES = fileURLToPath(new URL('../../', import.meta.url));
const SERVER_SIDE = [
  'protocol',
  'server',
  'core',
  'carnet',
  'render',
  'config',
  'mcp',
  'harness-claude-code',
];

function sourcesOf(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourcesOf(path);
    return /\.(ts|json)$/.test(entry.name) ? [path] : [];
  });
}

// The migrations keep the names the tables had when they were created.
const MIGRATIONS = 'carnet/src/db/schema.ts';

function hits(pattern: RegExp, except: string[] = []): string[] {
  return SERVER_SIDE.flatMap((name) =>
    sourcesOf(join(PACKAGES, name, 'src')).flatMap((path) =>
      except.includes(path.slice(PACKAGES.length))
        ? []
        : readFileSync(path, 'utf8')
            .split('\n')
            .flatMap((line, index) =>
              pattern.test(line) ? [`${path.slice(PACKAGES.length)}:${index + 1}`] : [],
            ),
    ),
  );
}

test('server-side code never names a client: no GUI, app, Desk or on screen', () => {
  expect(hits(/\bGUI\b|\bDesk\b|\bon screen\b|\b(?:the|Rucher|an?) app\b|\bapp's\b/)).toEqual([]);
});

test('a launch proposal is never called a card, in the code or on the wire', () => {
  expect(hits(/\b[Cc]ards?\b|(?<=[a-z])Cards?\b|launch_cards?/, [MIGRATIONS])).toEqual([]);
  expect(Object.keys(METHODS).filter((method) => /card/i.test(method))).toEqual([]);
});
