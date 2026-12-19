import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { requireKind } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import {
  checkDefinitions,
  customizeDefinition,
  definitions,
  kindsShowData,
  saveDefinition,
  workflowsShowData,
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
  const saved = saveDefinition(env, workspace, 'kinds', {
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
  const again = saveDefinition(env, workspace, 'kinds', {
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
    fields: { ...CHECKER, produces: ['worktree'], supervisor: ['triage'] },
    body: '',
  };
  const problems = checkDefinitions(env, workspace, 'kinds', draft);
  expect(problems.map((problem) => problem.message).join('\n')).toMatch(
    /produces worktree needs access worktree only/,
  );
  expect(problems[0]).toMatchObject({ name: 'broken', layer: 'workspace' });
  expect(() => saveDefinition(env, workspace, 'kinds', draft)).toThrow(
    /kind broken not saved: .*supervisor triage needs produces findings/,
  );
  expect(existsSync(join(workspace.definition, 'kinds', 'broken.md'))).toBe(false);
  expect(existsSync(join(user, 'kinds'))).toBe(false);
});

test('a kind draft that would break a workflow is refused', () => {
  const { env, workspace } = setup();
  saveDefinition(env, workspace, 'kinds', {
    layer: 'user',
    name: 'checker',
    fields: CHECKER,
    body: '',
  });
  saveDefinition(env, workspace, 'workflows', {
    layer: 'workspace',
    name: 'check-then-review',
    fields: { steps: [{ kind: 'checker' }, { kind: 'review', via: 'spawn' }] },
    body: '',
  });
  const problems = checkDefinitions(env, workspace, 'kinds', {
    layer: 'user',
    name: 'checker',
    fields: { ...CHECKER, mode: 'nope' },
    body: '',
  });
  expect(problems.map((problem) => problem.name)).toEqual(['checker', 'check-then-review']);
});

test('check without a draft lists every problem of the layers, a draft only those it brings', () => {
  const { env, workspace } = setup();
  const directory = join(workspace.definition, 'kinds');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'old.md'), '---\nname: old\nabbr: X\n---\n');
  expect(checkDefinitions(env, workspace, 'kinds')).toEqual([
    expect.objectContaining({ name: 'old', layer: 'workspace', path: join(directory, 'old.md') }),
  ]);
  expect(
    checkDefinitions(env, workspace, 'kinds', {
      layer: 'workspace',
      name: 'checker',
      fields: CHECKER,
      body: '',
    }),
  ).toEqual([]);
  expect(checkDefinitions(env, null, 'kinds')).toEqual([]);
});

test('the workspace layer needs a workspace; a file holding another definition is never overwritten', () => {
  const { env, workspace } = setup();
  expect(() =>
    saveDefinition(env, null, 'kinds', {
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
    saveDefinition(env, workspace, 'kinds', {
      layer: 'workspace',
      name: 'checker',
      fields: CHECKER,
      body: '',
    }),
  ).toThrow(/already holds the kind other/);
});

test('customizing a built-in kind writes the masking version, extending it under its name', () => {
  const { env, workspace } = setup();
  const saved = customizeDefinition(env, workspace, 'kinds', {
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
  expect(() =>
    customizeDefinition(env, workspace, 'kinds', { name: 'review', layer: 'workspace' }),
  ).toThrow(/already in the workspace layer/);
  expect(() =>
    customizeDefinition(env, workspace, 'kinds', { name: 'nothing', layer: 'user' }),
  ).toThrow(/No kind named nothing below the user layer/);
});

test('customizing under another name copies every field and keeps the cold root', () => {
  const { env, workspace } = setup();
  const saved = customizeDefinition(env, workspace, 'kinds', {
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

test('a workflow saves, customizes and copies through the same layers', () => {
  const { env, workspace } = setup();
  const masked = customizeDefinition(env, workspace, 'workflows', {
    name: 'feature',
    layer: 'user',
  });
  expect(readFileSync(masked.path, 'utf8')).toBe('---\nname: feature\nextends: feature\n---\n');
  const copy = customizeDefinition(env, workspace, 'workflows', {
    name: 'feature',
    layer: 'workspace',
    as: 'my-feature',
  });
  const workflows = definitions(env, workspace).workflows();
  expect(workflows.resolved.get('my-feature')?.value).toEqual(
    workflows.resolved.get('feature')?.value,
  );
  expect(copy.layer).toBe('workspace');
  expect(() =>
    saveDefinition(env, workspace, 'workflows', {
      layer: 'user',
      name: 'loose',
      fields: { steps: [{ kind: 'nothing' }] },
      body: '',
    }),
  ).toThrow(/workflow loose not saved: .*no valid kind named nothing/);
});

test("show gives a layer definition's own file for the editors, null for a built-in", () => {
  const { env, workspace } = setup();
  customizeDefinition(env, workspace, 'kinds', { name: 'review', layer: 'workspace' });
  saveDefinition(env, workspace, 'kinds', {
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
  customizeDefinition(env, workspace, 'workflows', { name: 'feature', layer: 'user' });
  const workflows = definitions(env, workspace).workflows();
  expect(workflowsShowData(workflows, 'feature').file).toEqual({
    extends: 'feature',
    fields: {},
    body: '',
  });
});
