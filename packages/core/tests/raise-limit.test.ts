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
import {
  globalConfig,
  globalConfigPath,
  overOffered,
  raisePoints,
  raiseTarget,
} from '../src/index.ts';

const RAISE = { from: 8, to: 10 };

function home(text?: string) {
  const root = mkdtempSync(join(tmpdir(), 'rucher-raise-'));
  const env: NodeJS.ProcessEnv = { RUCHER_HOME: root, HOME: root };
  const path = globalConfigPath(rucherPaths(env).config);
  mkdirSync(dirname(path), { recursive: true });
  if (text !== undefined) writeFileSync(path, text);
  return { root, env, path, read: () => readFileSync(path, 'utf8') };
}

test('an offer adds 2 points, stops at 100 % first, and never passes 125 %', () => {
  expect([8, 10, 11, 13, 20].map((from) => raiseTarget(from, 11))).toEqual([
    10,
    11,
    13,
    undefined,
    undefined,
  ]);
  expect(raiseTarget(2, 2)).toBeUndefined();
});

test('only machine.points changes, in the layout of the file', () => {
  const config = (points: number | string) =>
    `${JSON.stringify({ machine: { points, close: { margin: 8 } }, run: { effort: 'high' } }, null, 4)}\n`;
  const { env, read } = home(config(8));
  raisePoints(env, RAISE, 11);
  expect(read()).toBe(config('91%'));
});

test('over the computed limit its share is written, and at 100 % the key goes', () => {
  const over = home('{ "machine": { "points": "100%" } }');
  raisePoints(over.env, { from: 11, to: 13 }, 11);
  expect(globalConfig(over.env).get('machine.points')).toBe('119%');
  const whole = home('{ "machine": { "points": "91%" } }');
  raisePoints(whole.env, { from: 10, to: 11 }, 11);
  expect(JSON.parse(whole.read())).toEqual({ machine: {} });
});

test('a limit that was the default is written, with or without a config', () => {
  for (const text of [undefined, '{}', '{ "machine": { "close": { "margin": 8 } } }']) {
    const { env } = home(text);
    raisePoints(env, RAISE, 8);
    expect(globalConfig(env).get('machine.points')).toBe('125%');
  }
});

test('a config that is a link stays one', () => {
  const { root, env, path } = home();
  const real = join(root, 'dotfiles.json');
  writeFileSync(real, '{}');
  symlinkSync(real, path);
  raisePoints(env, RAISE, 8);
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
  expect(JSON.parse(readFileSync(real, 'utf8'))).toEqual({ machine: { points: '125%' } });
});

test('a limit changed meanwhile is refused in shares of the machine', () => {
  const { env, read } = home('{ "machine": { "points": 6 } }');
  expect(() => raisePoints(env, RAISE, 11)).toThrow(
    'The maximum room is now 55% of the machine, not 73%: nothing was changed',
  );
  expect(read()).toBe('{ "machine": { "points": 6 } }');
});

test('a broken config is left as it is', () => {
  for (const text of ['{ "machine": ', '{ "nonsense": 1 }']) {
    const { env, read } = home(text);
    expect(() => raisePoints(env, RAISE, 11)).toThrow();
    expect(read()).toBe(text);
  }
});

test('an open offer that goes further than one made now is over', () => {
  expect(overOffered({ from: 10, to: 12 }, 11)).toBe(true);
  expect(overOffered({ from: 10, to: 11 }, 11)).toBe(false);
  expect(overOffered({ from: 11, to: 13 }, 11)).toBe(false);
  expect(overOffered({ from: 13, to: 15 }, 11)).toBe(true);
});
