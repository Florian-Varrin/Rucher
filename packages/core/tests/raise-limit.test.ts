import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { rucherPaths } from '@rucher/system';
import { globalConfig, globalConfigPath, raisePoints } from '../src/index.ts';

const RAISE = { from: 8, to: 10 };

function home(text?: string) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-raise-'));
  const env: NodeJS.ProcessEnv = { RUCHER_HOME: root, HOME: root };
  const path = globalConfigPath(rucherPaths(env).config);
  mkdirSync(dirname(path), { recursive: true });
  if (text !== undefined) writeFileSync(path, text);
  return { root, env, path, read: () => readFileSync(path, 'utf8') };
}

test('only machine.points changes, in the layout of the file', () => {
  const config = (points: number) =>
    `${JSON.stringify({ machine: { points, close: { margin: 8 } }, run: { effort: 'high' } }, null, 4)}\n`;
  const { env, read } = home(config(8));
  raisePoints(env, RAISE);
  expect(read()).toBe(config(10));
});

test('a limit that was the default is written, with or without a config', () => {
  for (const text of [undefined, '{}', '{ "machine": { "close": { "margin": 8 } } }']) {
    const { env } = home(text);
    raisePoints(env, RAISE);
    expect(globalConfig(env).get('machine.points')).toBe(10);
  }
});

test('a config that is a link stays one', () => {
  const { root, env, path } = home();
  const real = join(root, 'dotfiles.json');
  writeFileSync(real, '{}');
  symlinkSync(real, path);
  raisePoints(env, RAISE);
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
  expect(JSON.parse(readFileSync(real, 'utf8'))).toEqual({ machine: { points: 10 } });
});

test('a limit changed meanwhile, or a broken config, is left as it is', () => {
  for (const text of ['{ "machine": { "points": 6 } }', '{ "machine": ', '{ "nonsense": 1 }']) {
    const { env, read } = home(text);
    expect(() => raisePoints(env, RAISE)).toThrow();
    expect(read()).toBe(text);
  }
});
