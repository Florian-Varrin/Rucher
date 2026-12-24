import { lstatSync, mkdtempSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  cp,
  exists,
  lstat,
  mkdir,
  readdir,
  readdirEntries,
  rename,
  rm,
  stat,
  writeFile,
} from '../src/index.ts';

const temporary = () => mkdtempSync(join(tmpdir(), 'rucher-system-'));

test('a link is told apart by lstat and followed by stat', () => {
  const root = temporary();
  writeFile(join(root, 'file'), 'text');
  symlinkSync(join(root, 'file'), join(root, 'link'));
  expect(lstat(join(root, 'link')).isSymbolicLink()).toBe(true);
  expect(stat(join(root, 'link'))?.isFile()).toBe(true);
});

test('an absent path throws from lstat and is undefined for stat', () => {
  const path = join(temporary(), 'absent');
  expect(exists(path)).toBe(false);
  expect(() => lstat(path)).toThrow(expect.objectContaining({ code: 'ENOENT' }));
  expect(stat(path)).toBeUndefined();
});

test('writeFile writes through a link and keeps the mode of the file', () => {
  const root = temporary();
  const target = join(root, 'file');
  writeFile(target, 'one');
  const mode = lstatSync(target).mode;
  symlinkSync(target, join(root, 'link'));
  writeFile(join(root, 'link'), 'two');
  expect(readFileSync(target, 'utf8')).toBe('two');
  expect(lstatSync(target).mode).toBe(mode);
});

test('folders are made, listed, copied, renamed and removed', () => {
  const root = temporary();
  expect(() => mkdir(join(root, 'a', 'b'))).toThrow();
  mkdir(join(root, 'a', 'b'), { recursive: true });
  writeFile(join(root, 'a', 'file'), '');
  cp(join(root, 'a'), join(root, 'c'), { recursive: true });
  rename(join(root, 'c'), join(root, 'd'));
  expect(readdir(root).sort()).toEqual(['a', 'd']);
  expect(
    Object.fromEntries(
      readdirEntries(join(root, 'd')).map((entry) => [entry.name, entry.isFile()]),
    ),
  ).toEqual({ b: false, file: true });
  expect(() => rm(join(root, 'd'))).toThrow();
  rm(join(root, 'd'), { recursive: true, force: true });
  expect(exists(join(root, 'd'))).toBe(false);
});
