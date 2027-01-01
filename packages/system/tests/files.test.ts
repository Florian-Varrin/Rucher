import * as fs from 'node:fs';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';

const { modes } = vi.hoisted(() => ({ modes: [] as number[] }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    renameSync: (from: fs.PathLike, to: fs.PathLike) => {
      modes.push(actual.statSync(from).mode & 0o777);
      return actual.renameSync(from, to);
    },
  };
});
import {
  appendFile,
  copyFile,
  cp,
  exists,
  lstat,
  mkdir,
  readdir,
  readdirEntries,
  readFile,
  readStart,
  realPathStrict,
  rename,
  rm,
  stat,
  writeFile,
  writeFileAtomic,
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

test('a missing path has no stat, while lstat and realPathStrict throw', () => {
  const missing = join(temporary(), 'none');
  expect(exists(missing)).toBe(false);
  expect(stat(missing)).toBeUndefined();
  expect(() => lstat(missing)).toThrow('ENOENT');
  expect(() => realPathStrict(missing)).toThrow('ENOENT');
});

test('a file is written, appended to, copied and removed with its folder', () => {
  const nested = join(temporary(), 'a', 'b');
  mkdir(nested, { recursive: true });
  writeFile(join(nested, 'one'), 'ab');
  appendFile(join(nested, 'one'), 'cd');
  copyFile(join(nested, 'one'), join(nested, 'two'));
  expect(readFile(join(nested, 'two'))).toBe('abcd');
  expect(readdir(nested).sort()).toEqual(['one', 'two']);
  rm(nested, { recursive: true, force: true });
  expect(exists(nested)).toBe(false);
});

test('only the start of a file is read, all of it when shorter', () => {
  const path = join(temporary(), 'long');
  writeFile(path, 'abcdef');
  expect(readStart(path, 3)).toBe('abc');
  expect(readStart(path, 100)).toBe('abcdef');
});

test('an atomic write with a mode is already that mode at the rename', () => {
  const path = join(temporary(), 'secret');
  const previous = process.umask(0o002);
  modes.length = 0;
  try {
    writeFileAtomic(path, 'secret', 0o600);
    expect(modes).toEqual([0o600]);
    expect(fs.statSync(path).mode & 0o777).toBe(0o600);
  } finally {
    process.umask(previous);
  }
});

test('a failed atomic write leaves no temporary file', () => {
  const path = join(temporary(), 'taken');
  mkdirSync(path);
  expect(() => writeFileAtomic(path, 'x', 0o600)).toThrow();
  expect(fs.existsSync(`${path}.${process.pid}.tmp`)).toBe(false);
});
