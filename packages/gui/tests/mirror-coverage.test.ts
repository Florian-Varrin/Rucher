import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vite-plus/test';
import { toolsFor } from '@rucher/core';
import { PARITY } from '@rucher/protocol';
import { NO_SCENARIO, STORY_KEYS } from './mirror-keys.ts';

test('each story is told by one test file', () => {
  const told = readdirSync(import.meta.dirname)
    .filter((file) => /^mirror-.*\.test\.ts$/.test(file))
    .flatMap((file) => {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      return [...source.matchAll(/^story\(\s*'([^']+)'/gm)].map((match) => match[1]!);
    });
  expect(told.sort()).toEqual(Object.keys(STORY_KEYS).sort());
});

test('every method and tool that writes has a scenario or a reason', () => {
  const covered = new Set<string>(Object.values(STORY_KEYS).flat());
  const methods = Object.keys(PARITY);
  const tools = toolsFor('server').map((tool) => tool.name);
  const all = [...methods, ...new Set(tools)];
  expect(all.filter((key) => !covered.has(key) && !(key in NO_SCENARIO))).toEqual([]);
  expect(Object.keys(NO_SCENARIO).filter((key) => !all.includes(key) || covered.has(key))).toEqual(
    [],
  );
});
