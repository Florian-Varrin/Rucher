import { loadLayered, parseFrontmatter } from '../src/index.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { tempDirectory } from './helpers.ts';

type Values = Record<string, unknown>;

function layer(files: Record<string, string>): string {
  const directory = tempDirectory('layer-');
  mkdirSync(directory, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text);
  return directory;
}

function load(user: Record<string, string>, workspace: Record<string, string> = {}) {
  return loadLayered<Values>({
    builtIns: [{ name: 'base', value: { a: 1, b: 1 }, body: 'Built in.' }],
    directories: [
      { layer: 'user', path: layer(user) },
      { layer: 'workspace', path: layer(workspace) },
    ],
    parse: (meta) => {
      if ('bad' in meta) throw new Error('bad is not a key');
      return meta;
    },
    merge: (base, child) => ({ ...base, ...child }),
    check: (value) => (value.b === 'forbidden' ? ['b cannot be forbidden'] : []),
  });
}

test('a --- inside a value does not end the frontmatter', () => {
  const parsed = parseFrontmatter(
    '---\ntitle: see ---\nname: off\ntext: |\n  ---\n  more\n---\nBody\n',
  );
  expect(parsed.meta).toMatchObject({ title: 'see ---', name: 'off' });
  expect(String(parsed.meta.text)).toContain('---');
  expect(String(parsed.meta.text)).toContain('more');
  expect(parsed.body).toBe('Body\n');
});

test('frontmatter parses nested yaml and keeps the body', () => {
  expect(
    parseFrontmatter(
      '---\nname: x\ngestures: { commit: human }\nsupervisor: [a, b]\n---\nNotes.\n',
    ),
  ).toEqual({
    meta: { name: 'x', gestures: { commit: 'human' }, supervisor: ['a', 'b'] },
    body: 'Notes.\n',
  });
  expect(parseFrontmatter('---\n---\n').meta).toEqual({});
  expect(() => parseFrontmatter('no block')).toThrow('no frontmatter');
  expect(() => parseFrontmatter('---\na: [\n---\n')).toThrow('invalid frontmatter');
  expect(() => parseFrontmatter('---\n- a\n---\n')).toThrow('expected keys');
});

test('a definition extends one below and the chain records each step', () => {
  const { resolved, problems } = load(
    { 'mine.md': '---\nextends: base\nb: 2\n---\nMine.\n' },
    { 'team.md': '---\nextends: mine\nc: 3\n---\n' },
  );
  expect(problems).toEqual([]);
  const team = resolved.get('team')!;
  expect(team.value).toEqual({ a: 1, b: 2, c: 3 });
  expect(team.chain.map((step) => `${step.name}:${step.layer}`)).toEqual([
    'team:workspace',
    'mine:user',
    'base:built-in',
  ]);
  expect(resolved.get('mine')!.body).toBe('Mine.');
});

test('a same name replaces the layer below, and may extend it', () => {
  const { top, resolved } = load(
    { 'base.md': '---\nextends: base\na: 2\n---\n' },
    { 'base.md': '---\nextends: base\nb: 3\n---\n' },
  );
  expect(top.get('base')!.layer).toBe('workspace');
  expect(resolved.get('base')!.value).toEqual({ a: 2, b: 3 });
  expect(resolved.get('base')!.chain).toHaveLength(3);
});

test('a name from the frontmatter wins over the file name', () => {
  const { resolved } = load({ 'file.md': '---\nname: other\n---\n' });
  expect(resolved.has('other')).toBe(true);
  expect(resolved.has('file')).toBe(false);
});

test('unknown bases, cycles, invalid files, failed checks and twins are problems', () => {
  const { resolved, problems } = load({
    'lost.md': '---\nextends: nowhere\n---\n',
    'one.md': '---\nextends: two\n---\n',
    'two.md': '---\nextends: one\n---\n',
    'broken.md': '---\nbad: true\n---\n',
    'child.md': '---\nextends: broken\n---\n',
    'unsafe.md': '---\nextends: base\nb: forbidden\n---\n',
    'twin.md': '---\nname: lost\n---\n',
    'nofront.md': 'just text',
  });
  const messages = Object.fromEntries(
    problems.map((problem) => [problem.path!.split('/').pop(), problem.message]),
  );
  expect(messages).toEqual({
    'twin.md': expect.stringContaining('lost is already defined by'),
    'lost.md': 'extends nowhere, which is not defined',
    'one.md': 'extends cycle through one',
    'two.md': 'extends cycle through one',
    'broken.md': 'bad is not a key',
    'child.md': 'extends broken, which is invalid',
    'unsafe.md': 'b cannot be forbidden',
    'nofront.md': expect.stringContaining('no frontmatter'),
  });
  expect([...resolved.keys()]).toEqual(['base']);
});

test('a draft is read in place of its file and is never cached', () => {
  const user = layer({ 'mine.md': '---\na: 2\n---\nMine.\n' });
  const path = join(user, 'mine.md');
  const drafted = loadLayered<Values>({
    builtIns: [{ name: 'base', value: { a: 1, b: 1 }, body: 'Built in.' }],
    directories: [
      { layer: 'user', path: user },
      { layer: 'workspace', path: layer({}) },
    ],
    parse: (meta) => meta,
    merge: (base, child) => ({ ...base, ...child }),
    draft: { path, source: '---\na: 9\n---\nDraft.\n' },
  });
  expect(drafted.resolved.get('mine')!.value).toMatchObject({ a: 9 });
  expect(drafted.resolved.get('mine')!.body).toBe('Draft.');
  expect(load({ 'mine.md': '---\na: 2\n---\nMine.\n' }).resolved.get('mine')!.value).toMatchObject({
    a: 2,
  });
});

test('a missing directory is an empty layer', () => {
  const { resolved, problems } = loadLayered<Values>({
    builtIns: [{ name: 'base', value: {} }],
    directories: [{ layer: 'user', path: join(tempDirectory(), 'missing') }],
    parse: (meta) => meta,
    merge: (base, child) => ({ ...base, ...child }),
  });
  expect(problems).toEqual([]);
  expect([...resolved.keys()]).toEqual(['base']);
});

function loadWithFallback(user: Record<string, string>, workspace: Record<string, string> = {}) {
  return loadLayered<Values>({
    builtIns: [
      { name: 'base', value: { a: 1 } },
      { name: 'link', value: { to: 'base' } },
    ],
    directories: [
      { layer: 'user', path: layer(user) },
      { layer: 'workspace', path: layer(workspace) },
    ],
    parse: (meta) => {
      if ('bad' in meta) throw new Error('bad is not a key');
      return meta;
    },
    merge: (base, child) => ({ ...base, ...child }),
    checkAll: (resolved) =>
      [...resolved.values()]
        .filter((definition) => {
          const to = definition.value.to;
          return typeof to === 'string' && !resolved.has(to);
        })
        .map((definition) => ({
          name: definition.name,
          message: `no ${String(definition.value.to)}`,
        })),
    fallback: true,
  });
}

test('with fallback, an invalid definition gives way to the valid one below it', () => {
  const { top, resolved, problems } = loadWithFallback(
    { 'base.md': '---\nextends: base\na: 2\n---\n' },
    { 'base.md': '---\nbad: true\n---\n', 'child.md': '---\nextends: base\nc: 3\n---\n' },
  );
  expect(top.get('base')!.layer).toBe('workspace');
  expect(resolved.get('base')!.layer).toBe('user');
  expect(resolved.get('base')!.value).toEqual({ a: 2 });
  expect(resolved.get('child')!.value).toEqual({ a: 2, c: 3 });
  expect(problems.map((problem) => `${problem.layer}: ${problem.message}`)).toEqual([
    'workspace: bad is not a key',
  ]);
});

test('without fallback, an invalid definition hides the name', () => {
  const { resolved } = load({}, { 'base.md': '---\nbad: true\n---\n' });
  expect(resolved.has('base')).toBe(false);
});

test('problems between definitions fall back too, until every one left holds', () => {
  const { resolved, problems } = loadWithFallback({
    'link.md': '---\nto: gone\n---\n',
    'chain.md': '---\nto: lost\n---\n',
  });
  expect(resolved.get('link')!.layer).toBe('built-in');
  expect(resolved.has('chain')).toBe(false);
  expect(problems.map((problem) => `${problem.name}: ${problem.message}`).sort()).toEqual([
    'chain: no lost',
    'link: no gone',
  ]);
});
