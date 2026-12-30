import { kindDirectories } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWorkspace } from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import { configCheck } from '../src/commands/config.ts';
import { kindsCheck, kindsList, kindsShow } from '../src/commands/kinds.ts';
import { makeIo, tempDirectory } from './helpers.ts';

function setup() {
  const env = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_CONFIG_DIR: tempDirectory('claude-') };
  const workspace = createWorkspace('shop', { env });
  const [user, own] = kindDirectories(rucherPaths(env).config, workspace);
  const write = (where: 'user' | 'workspace', name: string, text: string) => {
    const directory = (where === 'user' ? user : own)!.path;
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${name}.md`), text);
  };
  return { env, write };
}

const SECURITY =
  '---\nname: security-review\nextends: review\nabbr: sr\n---\nLook for injections.\n';

test('kinds list shows every layer with its tag, and the invalid ones', () => {
  const { env, write } = setup();
  write('workspace', 'security-review', SECURITY);
  write('user', 'broken', '---\nextends: nobody\n---\n');
  write('user', 'research', '---\nmode: sideways\n---\n');
  const io = makeIo({ env });
  expect(kindsList(io, { workspace: 'shop' })).toBe(0);
  const output = io.output.join('');
  expect(output).toMatch(/review\s+built-in\s+\[rv\]/);
  expect(output).toMatch(/security-review\s+workspace\s+\[sr\] extends review/);
  expect(output).toMatch(/broken\s+user.*invalid/);
  expect(output).toMatch(/research\s+built-in\s+\[rs\].*a definition above is invalid/);
  const json = makeIo({ env });
  expect(kindsList(json, { json: true })).toBe(0);
  expect(JSON.parse(json.output.join('')).map((row: { name: string }) => row.name)).toEqual([
    'research',
    'plan',
    'implement',
    'review',
    'verify',
    'free',
    'spec-index',
    'broken',
  ]);
});

test('kinds show names the definition that set each inherited field', () => {
  const { env, write } = setup();
  write('workspace', 'security-review', SECURITY);
  const io = makeIo({ env });
  expect(kindsShow(io, 'security-review', { workspace: 'shop' })).toBe(0);
  const output = io.output.join('');
  expect(output).toContain('security-review (workspace) → review (built-in)');
  expect(output).toContain('abbr = sr\n');
  expect(output).toContain('mode = cold  review');
  expect(output).toContain('then = [resume source, inject, spawn implement');
  expect(output).toContain('root = review');
  expect(output).toContain('Look for injections.');
  const json = makeIo({ env });
  expect(kindsShow(json, 'security-review', { workspace: 'shop', json: true })).toBe(0);
  expect(JSON.parse(json.output.join(''))).toMatchObject({
    name: 'security-review',
    abbr: 'sr',
    sources: { abbr: 'security-review', mode: 'review', contract: 'security-review' },
  });
  const missing = makeIo({ env });
  expect(kindsShow(missing, 'nope')).toBe(1);
  expect(missing.errors.join('')).toContain('no kind named nope');
});

test('kinds check and config check report invalid kinds', () => {
  const { env, write } = setup();
  const ok = makeIo({ env });
  expect(kindsCheck(ok)).toBe(0);
  expect(ok.output.join('')).toBe('kinds ok\n');
  write('workspace', 'writer', '---\nextends: research\nabbr: wr\naccess: isolated\n---\n');
  const io = makeIo({ env });
  expect(kindsCheck(io)).toBe(1);
  expect(io.errors.join('')).toContain(
    "writer.md: access isolated is wider than research's (read-only), whose cold agent runs it",
  );
  const config = makeIo({ env });
  expect(configCheck(config)).toBe(1);
  expect(config.errors.join('')).toContain('writer.md: access isolated is wider');
});
