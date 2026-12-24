import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir as osHomedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  expandHome,
  homedir,
  realPath,
  realPathStrict,
  removeInside,
  rucherPaths,
  strictlyInside,
  tmpdir as systemTmpdir,
} from '../src/index.ts';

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

test('a link is resolved strictly, a missing path throws', () => {
  const root = realPath(mkdtempSync(join(tmpdir(), 'rucher-system-')));
  writeFileSync(join(root, 'file'), '');
  symlinkSync(join(root, 'file'), join(root, 'link'));
  expect(realPathStrict(join(root, 'link'))).toBe(join(root, 'file'));
  expect(() => realPathStrict(join(root, 'missing'))).toThrow('ENOENT');
});

test("the home and temporary folders are the machine's", () => {
  expect(homedir()).toBe(osHomedir());
  expect(systemTmpdir()).toBe(tmpdir());
});
