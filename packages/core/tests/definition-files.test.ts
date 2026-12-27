import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { requireKind } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import {
  checkDraft,
  customizeDefinition,
  definitions,
  kindsListData,
  kindsShowData,
  saveDefinition,
} from '../src/index.ts';
import { tempDirectory, testHome } from './helpers.ts';

function setup() {
  const env = testHome();
  const workspace = { definition: tempDirectory('definition-'), config: new Map() };
  const user = rucherPaths(env).config;
  return { env, workspace, user };
}

const CHECKER = {
  abbr: 'ck',
  mode: 'fork',
  access: 'read-only',
  produces: ['report'],
  supervisor: ['read'],
  then: ['inject'],
};

test('a saved kind is read back at once, in its layer', () => {
  const { env, workspace, user } = setup();
  const saved = saveDefinition(env, workspace, {
    layer: 'user',
    name: 'checker',
    fields: CHECKER,
    body: 'Check the docs.',
  });
  expect(saved).toEqual({
    name: 'checker',
    layer: 'user',
    path: join(user, 'kinds', 'checker.md'),
    created: true,
  });
  expect(requireKind(definitions(env, workspace).kinds(), 'checker')).toMatchObject({
    layer: 'user',
    abbr: 'ck',
    contract: 'Check the docs.',
  });
  const again = saveDefinition(env, workspace, {
    layer: 'user',
    name: 'checker',
    fields: { ...CHECKER, abbr: 'chk' },
    body: 'Check the docs twice.',
  });
  expect(again.created).toBe(false);
  expect(requireKind(definitions(env, workspace).kinds(), 'checker')).toMatchObject({
    abbr: 'chk',
    contract: 'Check the docs twice.',
  });
});

test('an invalid kind is refused with its problems, and nothing is written', () => {
  const { env, workspace, user } = setup();
  const draft = {
    layer: 'workspace' as const,
    name: 'broken',
    fields: { ...CHECKER, produces: ['changes'], supervisor: ['triage'] },
    body: '',
  };
  const problems = checkDraft(env, workspace, draft).problems;
  expect(problems.map((problem) => problem.message).join('\n')).toMatch(
    /produces changes needs access isolated only/,
  );
  expect(problems[0]).toMatchObject({ name: 'broken', layer: 'workspace' });
  expect(() => saveDefinition(env, workspace, draft)).toThrow(
    /kind broken not saved: .*supervisor triage needs produces findings/,
  );
  expect(existsSync(join(workspace.definition, 'kinds', 'broken.md'))).toBe(false);
  expect(existsSync(join(user, 'kinds'))).toBe(false);
});

test('check without a draft lists every problem of the layers, a draft only those it brings', () => {
  const { env, workspace } = setup();
  const directory = join(workspace.definition, 'kinds');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'old.md'), '---\nname: old\nabbr: X\n---\n');
  expect(checkDraft(env, workspace).problems).toEqual([
    expect.objectContaining({ name: 'old', layer: 'workspace', path: join(directory, 'old.md') }),
  ]);
  expect(
    checkDraft(env, workspace, {
      layer: 'workspace',
      name: 'checker',
      fields: CHECKER,
      body: '',
    }).problems,
  ).toEqual([]);
  expect(checkDraft(env, null).problems).toEqual([]);
});

test('the workspace layer needs a workspace; a file holding another definition is never overwritten', () => {
  const { env, workspace } = setup();
  expect(() =>
    saveDefinition(env, null, {
      layer: 'workspace',
      name: 'checker',
      fields: CHECKER,
      body: '',
    }),
  ).toThrow(/needs a workspace/);
  const directory = join(workspace.definition, 'kinds');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'checker.md'), `---\nname: other\n---\n`);
  expect(() =>
    saveDefinition(env, workspace, {
      layer: 'workspace',
      name: 'checker',
      fields: CHECKER,
      body: '',
    }),
  ).toThrow(/already holds the kind other/);
});

test('customizing a built-in kind writes the masking version, extending it under its name', () => {
  const { env, workspace } = setup();
  const saved = customizeDefinition(env, workspace, {
    name: 'review',
    layer: 'workspace',
  });
  expect(saved).toMatchObject({ name: 'review', layer: 'workspace', created: true });
  expect(readFileSync(saved.path, 'utf8')).toBe('---\nname: review\nextends: review\n---\n');
  const kinds = definitions(env, workspace).kinds();
  expect(kinds.resolved.get('review')?.chain.map((link) => link.layer)).toEqual([
    'workspace',
    'built-in',
  ]);
  expect(() => customizeDefinition(env, workspace, { name: 'review', layer: 'workspace' })).toThrow(
    /already in the workspace layer/,
  );
  expect(() => customizeDefinition(env, workspace, { name: 'nothing', layer: 'user' })).toThrow(
    /No kind named nothing below the user layer/,
  );
});

test('customizing under another name copies every field and keeps the cold root', () => {
  const { env, workspace } = setup();
  const saved = customizeDefinition(env, workspace, {
    name: 'review',
    layer: 'user',
    as: 'security-review',
  });
  const kinds = definitions(env, workspace).kinds();
  const copy = requireKind(kinds, 'security-review');
  const review = requireKind(kinds, 'review');
  expect(copy).toEqual({ ...review, name: 'security-review', layer: 'user' });
  expect(readFileSync(saved.path, 'utf8')).toMatch(
    /^---\nname: security-review\nextends: review\n/,
  );
});

test("show gives a layer definition's own file for the editors, null for a built-in", () => {
  const { env, workspace } = setup();
  customizeDefinition(env, workspace, { name: 'review', layer: 'workspace' });
  saveDefinition(env, workspace, {
    layer: 'user',
    name: 'checker',
    fields: CHECKER,
    body: 'Check the docs.',
  });
  const kinds = definitions(env, workspace).kinds();
  expect(kindsShowData(kinds, 'review').file).toEqual({ extends: 'review', fields: {}, body: '' });
  expect(kindsShowData(kinds, 'checker').file).toMatchObject({
    extends: null,
    fields: { abbr: 'ck', access: 'read-only' },
    body: 'Check the docs.',
  });
  expect(kindsShowData(kinds, 'plan').file).toBeNull();
});

test('a draft check gives the definition it merges to, even with problems', () => {
  const { env, workspace } = setup();
  const draft = { layer: 'user' as const, name: 'checker', fields: CHECKER, body: 'Check.' };
  expect(checkDraft(env, workspace)).toEqual({
    problems: [],
    resolved: null,
    sources: null,
  });
  const valid = checkDraft(env, workspace, draft);
  expect(valid.problems).toEqual([]);
  expect(valid.resolved).toMatchObject({
    name: 'checker',
    layer: 'user',
    abbr: 'ck',
    target: 'none',
    contract: 'Check.',
  });
  const broken = checkDraft(env, workspace, {
    ...draft,
    fields: { ...CHECKER, supervisor: ['triage'] },
  });
  expect(broken.problems).not.toEqual([]);
  expect(broken.resolved).toMatchObject({ name: 'checker', abbr: 'ck', supervisor: ['triage'] });
  const partial = checkDraft(env, workspace, { ...draft, fields: { abbr: 'ck' } });
  expect(partial.problems).not.toEqual([]);
  expect(partial.resolved).toMatchObject({ abbr: 'ck', contract: 'Check.' });
  expect(partial.resolved).not.toHaveProperty('mode');
  const unreadable = checkDraft(env, workspace, {
    ...draft,
    fields: { ...CHECKER, abbr: '', mode: 'nope' },
  });
  expect(unreadable.problems).not.toEqual([]);
  expect(unreadable.resolved).toMatchObject({ name: 'checker', supervisor: ['read'] });
  expect(unreadable.resolved).not.toHaveProperty('abbr');
  expect(unreadable.resolved).not.toHaveProperty('mode');

  const inherited = checkDraft(env, workspace, {
    ...draft,
    extends: 'review',
    fields: { abbr: 'x' },
  });
  expect(inherited.problems).not.toEqual([]);
  expect(inherited.resolved).toMatchObject({ abbr: expect.any(String), mode: 'cold' });

  const missingBase = checkDraft(env, workspace, {
    ...draft,
    extends: 'nowhere',
    fields: { abbr: 'ck', mode: 'nope' },
  });
  expect(missingBase.problems).not.toEqual([]);
  expect(missingBase.resolved).toMatchObject({ name: 'checker', abbr: 'ck' });
  expect(missingBase.resolved).not.toHaveProperty('mode');

  const brokenBase = join(workspace.definition, 'kinds');
  mkdirSync(brokenBase, { recursive: true });
  writeFileSync(join(brokenBase, 'base.md'), '---\nname: base\nabbr: bs\nmode: fork\n---\n');
  const onBrokenBase = checkDraft(env, workspace, {
    ...draft,
    layer: 'workspace',
    extends: 'base',
    fields: { access: 'read-only' },
  });
  expect(onBrokenBase.problems).not.toEqual([]);
  expect(onBrokenBase.resolved).toMatchObject({ abbr: 'bs', mode: 'fork', access: ['read-only'] });

  saveDefinition(env, workspace, { ...draft, layer: 'workspace' });
  expect(checkDraft(env, workspace, draft).resolved).toBeNull();
});

test('a cyclic base is left out of the draft, and an invalid row keeps its declared extends', () => {
  const { env, workspace } = setup();
  const directory = join(workspace.definition, 'kinds');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'b.md'), '---\nname: b\nextends: a\nabbr: bb\nmode: fork\n---\n');
  const draft = {
    layer: 'workspace' as const,
    name: 'a',
    extends: 'b',
    fields: { abbr: 'aa' },
    body: '',
  };
  const cyclic = checkDraft(env, workspace, draft);
  expect(cyclic.problems).not.toEqual([]);
  expect(cyclic.resolved).toMatchObject({ name: 'a', abbr: 'aa' });
  expect(cyclic.resolved).not.toHaveProperty('mode');

  writeFileSync(join(directory, 'bad.md'), '---\nname: bad\nextends: review\nmode: nope\n---\n');
  const row = kindsListData(definitions(env, workspace).kinds()).kinds.find(
    (kind) => kind.name === 'bad',
  );
  expect(row).toMatchObject({ extends: 'review' });
});
