import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { expandHome, removeInside, rucherPaths, strictlyInside } from '../src/index.ts';

test('only a folder strictly inside the root is removed', () => {
  const root = mkdtempSync(join(tmpdir(), 'rucher-system-'));
  const inside = join(root, 'a');
  mkdirSync(inside);
  expect(strictlyInside(root, root)).toBe(false);
  expect(removeInside(root, root)).toBe(false);
  expect(removeInside(root, join(root, '..'))).toBe(false);
  expect(removeInside(root, inside)).toBe(true);
  expect(existsSync(inside)).toBe(false);
  expect(existsSync(root)).toBe(true);
});

test('a leading ~ is the home folder of the given env', () => {
  expect(expandHome('~/code', { HOME: '/home/shop' })).toBe('/home/shop/code');
  expect(expandHome('code/~', { HOME: '/home/shop' })).toBe('code/~');
});

test('the config folder follows RUCHER_HOME, else XDG_CONFIG_HOME', () => {
  expect(rucherPaths({ RUCHER_HOME: '/r' }).config).toBe('/r/config');
  expect(rucherPaths({ HOME: '/h', XDG_CONFIG_HOME: '/x' }).config).toBe('/x/rucher');
});
