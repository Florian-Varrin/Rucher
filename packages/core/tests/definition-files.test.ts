import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { requireKind } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import {
  checkDraft,
  checkPresetDraft,
  chooseOriginal,
  choosePresetOriginal,
  createWorkspace,
  customizeDefinition,
  customizePreset,
  definitions,
  deleteDefinition,
  deletePreset,
  dropWorkspace,
  kindsListData,
  kindsShowData,
  loadWorkspace,
  openWorkspaceCarnet,
  originalState,
  presetsShowData,
  renameDefinition,
  renamePreset,
  renameWorkspace,
  saveDefinition,
  savePreset,
  undoable,
  undoDefinitionChange,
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
    preview: '',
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

function writeKind(folder: string, name: string, text: string) {
  mkdirSync(join(folder, 'kinds'), { recursive: true });
  writeFileSync(join(folder, 'kinds', `${name}.md`), text);
}

function writePreset(folder: string, name: string, text: string) {
  mkdirSync(join(folder, 'presets'), { recursive: true });
  writeFileSync(join(folder, 'presets', `${name}.md`), text);
}

const REVIEWER = `---
name: checker
abbr: ck
mode: fork
access: read-only
produces: [report]
supervisor: [read]
then: [inject]
---
Original contract.
`;

test('a customized kind keeps only what changes, so an untouched prompt follows an update', () => {
  const { env, workspace, user } = setup();
  writeKind(user, 'checker', REVIEWER);
  const saved = customizeDefinition(env, workspace, { name: 'checker', layer: 'workspace' });
  expect(readFileSync(saved.path, 'utf8')).toBe('---\nname: checker\nextends: checker\n---\n');
  writeKind(user, 'checker', REVIEWER.replace('Original contract.', 'Updated contract.'));
  expect(requireKind(definitions(env, workspace).kinds(), 'checker').contract).toBe(
    'Updated contract.',
  );
  expect(originalState(env, workspace, 'kinds', 'checker')).toEqual({
    originalChanged: false,
    differences: null,
  });
});

test('a changed prompt is flagged when the original moves, and both choices settle it', () => {
  const { env, workspace, user } = setup();
  writeKind(user, 'checker', REVIEWER);
  customizeDefinition(env, workspace, { name: 'checker', layer: 'workspace' });
  saveDefinition(env, workspace, {
    layer: 'workspace',
    name: 'checker',
    extends: 'checker',
    fields: {},
    body: 'Mine.',
  });
  expect(readFileSync(join(workspace.definition, 'kinds', 'checker.md'), 'utf8')).toContain(
    'Mine.',
  );
  writeKind(user, 'checker', REVIEWER.replace('Original contract.', 'Updated contract.'));
  expect(originalState(env, workspace, 'kinds', 'checker')).toEqual({
    originalChanged: true,
    originalLayer: expect.any(String),
    differences: { before: 'Original contract.', after: 'Updated contract.' },
  });
  chooseOriginal(env, workspace, 'checker', 'keep');
  expect(requireKind(definitions(env, workspace).kinds(), 'checker').contract).toBe('Mine.');
  expect(originalState(env, workspace, 'kinds', 'checker').originalChanged).toBe(false);

  writeKind(user, 'checker', REVIEWER.replace('Original contract.', 'Third contract.'));
  expect(originalState(env, workspace, 'kinds', 'checker').originalChanged).toBe(true);
  chooseOriginal(env, workspace, 'checker', 'take');
  expect(readFileSync(join(workspace.definition, 'kinds', 'checker.md'), 'utf8')).toBe(
    '---\nname: checker\nextends: checker\n---\n',
  );
  expect(requireKind(definitions(env, workspace).kinds(), 'checker').contract).toBe(
    'Third contract.',
  );
  expect(originalState(env, workspace, 'kinds', 'checker').originalChanged).toBe(false);
});

test('saving the inherited prompt does not copy it', () => {
  const { env, workspace, user } = setup();
  writeKind(user, 'checker', REVIEWER);
  customizeDefinition(env, workspace, { name: 'checker', layer: 'workspace' });
  saveDefinition(env, workspace, {
    layer: 'workspace',
    name: 'checker',
    extends: 'checker',
    fields: { abbr: 'ck' },
    body: 'Original contract.',
  });
  expect(readFileSync(join(workspace.definition, 'kinds', 'checker.md'), 'utf8')).toBe(
    '---\nname: checker\nextends: checker\nabbr: ck\n---\n',
  );
});

test('a kind can be renamed in its layer', () => {
  const { env, workspace } = setup();
  saveDefinition(env, workspace, {
    layer: 'user',
    name: 'checker',
    fields: CHECKER,
    body: 'Check the docs.',
  });
  const renamed = renameDefinition(env, workspace, {
    name: 'checker',
    to: 'auditor',
    layer: 'user',
  });
  expect(renamed).toMatchObject({ name: 'auditor', layer: 'user', created: false });
  expect(requireKind(definitions(env, workspace).kinds(), 'auditor').abbr).toBe('ck');
});

test('a customized preset keeps only what changes, so an untouched text follows an update', () => {
  const { env, workspace, user } = setup();
  writePreset(user, 'study', '---\nkind: research\nmode: cold\n---\nFirst text.\n');
  const saved = customizePreset(env, workspace, { name: 'study', layer: 'workspace' });
  expect(readFileSync(saved.path, 'utf8')).toBe('---\nname: study\nextends: study\n---\n');
  writePreset(user, 'study', '---\nkind: research\nmode: cold\n---\nSecond text.\n');
  expect(presetsShowData(definitions(env, workspace).presets(), 'study').preset?.text).toBe(
    'Second text.',
  );
  expect(originalState(env, workspace, 'presets', 'study').originalChanged).toBe(false);
});

test('a changed preset text is flagged, and Keep mine or Take the new one settle it', () => {
  const { env, workspace, user } = setup();
  writePreset(user, 'study', '---\nkind: research\nmode: cold\n---\nFirst text.\n');
  customizePreset(env, workspace, { name: 'study', layer: 'workspace' });
  savePreset(env, workspace, {
    layer: 'workspace',
    name: 'study',
    extends: 'study',
    fields: {},
    body: 'Mine.',
  });
  writePreset(user, 'study', '---\nkind: research\nmode: cold\n---\nSecond text.\n');
  expect(originalState(env, workspace, 'presets', 'study')).toEqual({
    originalChanged: true,
    originalLayer: expect.any(String),
    differences: { before: 'First text.', after: 'Second text.' },
  });
  choosePresetOriginal(env, workspace, 'study', 'keep');
  expect(presetsShowData(definitions(env, workspace).presets(), 'study').preset?.text).toBe(
    'Mine.',
  );
  expect(originalState(env, workspace, 'presets', 'study').originalChanged).toBe(false);

  writePreset(user, 'study', '---\nkind: research\nmode: cold\n---\nThird text.\n');
  choosePresetOriginal(env, workspace, 'study', 'take');
  expect(presetsShowData(definitions(env, workspace).presets(), 'study').preset?.text).toBe(
    'Third text.',
  );
});

test('a preset draft is checked, previewed and renamed', () => {
  const { env, workspace } = setup();
  const draft = {
    layer: 'user' as const,
    name: 'study',
    fields: { kind: 'research', mode: 'cold' },
    body: 'Read first.',
  };
  const checked = checkPresetDraft(env, workspace, draft);
  expect(checked.problems).toEqual([]);
  expect(checked.preview).toContain('kind: research');
  expect(checked.resolved).toMatchObject({ name: 'study', kind: 'research', text: 'Read first.' });
  expect(checked.sources).toMatchObject({ kind: 'study', text: 'study' });
  savePreset(env, workspace, draft);
  const renamed = renamePreset(env, workspace, { name: 'study', to: 'notes', layer: 'user' });
  expect(renamed.name).toBe('notes');
  expect(presetsShowData(definitions(env, workspace).presets(), 'notes').sources).toMatchObject({
    kind: 'notes',
    text: 'notes',
  });
});

test('a broken customized file is shown as invalid, and a form save cannot erase it', () => {
  const { env, workspace } = setup();
  const prompt = 'Keep this long prompt until the file is fixed.';
  writePreset(
    workspace.definition,
    'feature',
    `---\nname: feature\nextends: feature\nmode: banana\n---\n${prompt}\n`,
  );
  const shown = presetsShowData(definitions(env, workspace).presets(), 'feature');
  expect(shown).toMatchObject({
    valid: false,
    path: join(workspace.definition, 'presets', 'feature.md'),
  });
  expect(shown.raw).toContain(prompt);
  expect(shown.raw).toContain('mode: banana');
  expect(() =>
    savePreset(env, workspace, {
      layer: 'workspace',
      name: 'feature',
      extends: 'feature',
      fields: {},
      body: '',
    }),
  ).toThrow(/fix the file before saving from the form/);
  expect(readFileSync(join(workspace.definition, 'presets', 'feature.md'), 'utf8')).toContain(
    prompt,
  );
  savePreset(
    env,
    workspace,
    { layer: 'workspace', name: 'feature', fields: {}, body: '' },
    `---\nname: feature\nextends: feature\n---\n`,
  );
  expect(presetsShowData(definitions(env, workspace).presets(), 'feature').valid).toBe(true);

  writeKind(
    workspace.definition,
    'review',
    `---\nname: review\nextends: review\nmode: banana\n---\nKeep this contract.\n`,
  );
  const kind = kindsShowData(definitions(env, workspace).kinds(), 'review');
  expect(kind).toMatchObject({
    valid: false,
    path: join(workspace.definition, 'kinds', 'review.md'),
  });
  expect(kind.raw).toContain('Keep this contract.');
  expect(() =>
    saveDefinition(env, workspace, {
      layer: 'workspace',
      name: 'review',
      extends: 'review',
      fields: {},
      body: '',
    }),
  ).toThrow(/fix the file before saving from the form/);
});

test('a raw save that still holds the inherited text does not copy it', () => {
  const { env, workspace, user } = setup();
  writePreset(user, 'study', '---\nkind: research\nmode: cold\n---\nFirst text.\n');
  customizePreset(env, workspace, { name: 'study', layer: 'workspace' });
  savePreset(
    env,
    workspace,
    { layer: 'workspace', name: 'study', fields: {}, body: '' },
    '---\nname: study\nextends: study\nmode: cold\n---\nFirst text.\n',
  );
  expect(readFileSync(join(workspace.definition, 'presets', 'study.md'), 'utf8')).toBe(
    '---\nname: study\nextends: study\nmode: cold\n---\n',
  );
  writePreset(user, 'study', '---\nkind: research\nmode: cold\n---\nSecond text.\n');
  expect(presetsShowData(definitions(env, workspace).presets(), 'study').preset?.text).toBe(
    'Second text.',
  );
});

test('a raw save whose declared name differs is refused for kinds and presets', () => {
  const { env, workspace, user } = setup();
  saveDefinition(env, workspace, {
    layer: 'user',
    name: 'checker',
    fields: CHECKER,
    body: 'Check the docs.',
  });
  expect(() =>
    saveDefinition(
      env,
      workspace,
      { layer: 'user', name: 'checker', fields: {}, body: '' },
      '---\nname: other\nabbr: ck\nmode: fork\naccess: read-only\nproduces: [report]\nsupervisor: [read]\nthen: [inject]\n---\nCheck the docs.\n',
    ),
  ).toThrow(/kind checker not saved: the file names other; use Rename to change the name/);
  expect(readFileSync(join(user, 'kinds', 'checker.md'), 'utf8')).toContain('name: checker');
  expect(existsSync(join(user, 'kinds', 'other.md'))).toBe(false);
  savePreset(env, workspace, {
    layer: 'user',
    name: 'study',
    fields: { kind: 'research', mode: 'cold' },
    body: 'Read first.',
  });
  expect(() =>
    savePreset(
      env,
      workspace,
      { layer: 'user', name: 'study', fields: {}, body: '' },
      '---\nname: notes\nkind: research\nmode: cold\n---\nRead first.\n',
    ),
  ).toThrow(/preset study not saved: the file names notes; use Rename to change the name/);
  expect(readFileSync(join(user, 'presets', 'study.md'), 'utf8')).toContain('name: study');
  expect(existsSync(join(user, 'presets', 'notes.md'))).toBe(false);
});

test('rename is refused while another definition or a run key still uses the old name', () => {
  const { env, workspace, user } = setup();
  savePreset(env, workspace, {
    layer: 'user',
    name: 'study',
    fields: { kind: 'research', mode: 'cold' },
    body: 'Read first.',
  });
  savePreset(env, workspace, {
    layer: 'user',
    name: 'notes',
    extends: 'study',
    fields: {},
    body: '',
  });
  expect(() => renamePreset(env, workspace, { name: 'study', to: 'brief', layer: 'user' })).toThrow(
    /used by preset notes/,
  );
  expect(existsSync(join(user, 'presets', 'study.md'))).toBe(true);

  saveDefinition(env, workspace, {
    layer: 'user',
    name: 'chk',
    fields: CHECKER,
    body: 'Check.',
  });
  savePreset(env, workspace, {
    layer: 'user',
    name: 'audit',
    fields: { kind: 'chk', mode: 'fork' },
    body: '',
  });
  expect(() =>
    renameDefinition(env, workspace, { name: 'chk', to: 'auditk', layer: 'user' }),
  ).toThrow(/used by preset audit/);

  deletePreset(env, workspace, 'audit');
  writeFileSync(join(user, 'config.json'), JSON.stringify({ run: { chk: { model: 'opus' } } }));
  expect(() =>
    renameDefinition(env, workspace, { name: 'chk', to: 'auditk', layer: 'user' }),
  ).toThrow(/config\.json/);
});

test('a new save never overwrites a duplicate file dropped from the loaded names', () => {
  const { env, workspace } = setup();
  const directory = join(workspace.definition, 'presets');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'a.md'), '---\nname: x\nkind: research\n---\nKeep a.\n');
  writeFileSync(join(directory, 'b.md'), '---\nname: x\nkind: research\n---\nKeep b.\n');
  expect(() =>
    savePreset(env, workspace, {
      layer: 'workspace',
      name: 'b',
      fields: { kind: 'research' },
      body: 'New.',
    }),
  ).toThrow(/already holds a preset/);
  expect(readFileSync(join(directory, 'b.md'), 'utf8')).toContain('Keep b.');
});

test('a definition can be renamed to its file name', () => {
  const { env, workspace, user } = setup();
  mkdirSync(join(user, 'presets'), { recursive: true });
  writeFileSync(
    join(user, 'presets', 'notes.md'),
    '---\nname: study\nkind: research\nmode: cold\n---\nRead first.\n',
  );
  const renamed = renamePreset(env, workspace, { name: 'study', to: 'notes', layer: 'user' });
  expect(renamed).toMatchObject({ name: 'notes', path: join(user, 'presets', 'notes.md') });
  expect(readFileSync(renamed.path, 'utf8')).toMatch(/^---\nname: notes\n/);
  expect(presetsShowData(definitions(env, workspace).presets(), 'notes').preset?.text).toBe(
    'Read first.',
  );
});

test('renaming a workspace moves the stored originals with it', () => {
  const env = testHome();
  const repo = tempDirectory('repo-');
  mkdirSync(repo, { recursive: true });
  createWorkspace('shop', { env, repos: [repo] });
  const workspace = loadWorkspace('shop', env);
  const carnet = openWorkspaceCarnet(workspace, { env });
  writePreset(
    rucherPaths(env).config,
    'study',
    '---\nkind: research\nmode: cold\n---\nFirst text.\n',
  );
  customizePreset(env, workspace, { name: 'study', layer: 'workspace' });
  savePreset(env, workspace, {
    layer: 'workspace',
    name: 'study',
    extends: 'study',
    fields: {},
    body: 'Mine.',
  });
  writePreset(
    rucherPaths(env).config,
    'study',
    '---\nkind: research\nmode: cold\n---\nSecond text.\n',
  );
  expect(originalState(env, workspace, 'presets', 'study').originalChanged).toBe(true);
  renameWorkspace(carnet.db, 'shop', 'store', { env, isAlive: () => false });
  const store = loadWorkspace('store', env);
  expect(originalState(env, store, 'presets', 'study')).toEqual({
    originalChanged: true,
    originalLayer: expect.any(String),
    differences: { before: 'First text.', after: 'Second text.' },
  });
  carnet.close();
});

test('a file that reads but does not resolve is shown as invalid, and a form save cannot erase it', () => {
  const { env, workspace } = setup();
  const prompt = 'Keep this prompt while the base is missing.';
  writePreset(
    workspace.definition,
    'feature',
    `---\nname: feature\nextends: nope\n---\n${prompt}\n`,
  );
  const missingBase = presetsShowData(definitions(env, workspace).presets(), 'feature');
  expect(missingBase).toMatchObject({
    valid: false,
    path: join(workspace.definition, 'presets', 'feature.md'),
  });
  expect(missingBase.raw).toContain(prompt);
  expect(missingBase.file).toMatchObject({ extends: 'nope', body: prompt });
  expect(() =>
    savePreset(env, workspace, {
      layer: 'workspace',
      name: 'feature',
      extends: 'feature',
      fields: {},
      body: '',
    }),
  ).toThrow(/fix the file before saving from the form/);
  expect(readFileSync(join(workspace.definition, 'presets', 'feature.md'), 'utf8')).toContain(
    prompt,
  );

  writePreset(workspace.definition, 'study', `---\nname: study\nkind: nope\n---\n${prompt}\n`);
  const missingKind = presetsShowData(definitions(env, workspace).presets(), 'study');
  expect(missingKind).toMatchObject({
    valid: false,
    path: join(workspace.definition, 'presets', 'study.md'),
  });
  expect(missingKind.raw).toContain('kind: nope');
  expect(() =>
    savePreset(env, workspace, {
      layer: 'workspace',
      name: 'study',
      fields: { kind: 'research' },
      body: '',
    }),
  ).toThrow(/fix the file before saving from the form/);

  writeKind(
    workspace.definition,
    'review',
    `---\nname: review\nextends: nope\n---\nKeep this contract.\n`,
  );
  const kindBase = kindsShowData(definitions(env, workspace).kinds(), 'review');
  expect(kindBase).toMatchObject({
    valid: false,
    path: join(workspace.definition, 'kinds', 'review.md'),
  });
  expect(kindBase.raw).toContain('Keep this contract.');
  expect(kindBase.file).toMatchObject({ extends: 'nope' });
  expect(() =>
    saveDefinition(env, workspace, {
      layer: 'workspace',
      name: 'review',
      extends: 'review',
      fields: {},
      body: '',
    }),
  ).toThrow(/fix the file before saving from the form/);

  writeKind(
    workspace.definition,
    'plan',
    `---\nname: plan\nextends: plan\nmode: nope\n---\nKeep this plan.\n`,
  );
  const kindCheck = kindsShowData(definitions(env, workspace).kinds(), 'plan');
  expect(kindCheck).toMatchObject({
    valid: false,
    path: join(workspace.definition, 'kinds', 'plan.md'),
  });
  expect(kindCheck.raw).toContain('Keep this plan.');
  expect(() =>
    saveDefinition(env, workspace, {
      layer: 'workspace',
      name: 'plan',
      extends: 'plan',
      fields: {},
      body: '',
    }),
  ).toThrow(/fix the file before saving from the form/);
});

test('renaming a preset is not blocked by a kind of the same name', () => {
  const { env, workspace, user } = setup();
  writePreset(user, 'review', '---\nkind: research\nmode: cold\n---\nRead first.\n');
  customizeDefinition(env, workspace, { name: 'review', layer: 'user' });
  const renamed = renamePreset(env, workspace, { name: 'review', to: 'notes', layer: 'user' });
  expect(renamed.name).toBe('notes');
  expect(presetsShowData(definitions(env, workspace).presets(), 'notes').preset?.text).toBe(
    'Read first.',
  );
});

test('renaming a user definition is refused when a workspace still uses the old name', () => {
  const env = testHome();
  const repo = tempDirectory('repo-');
  mkdirSync(repo, { recursive: true });
  const workspace = createWorkspace('shop', { env, repos: [repo] });
  savePreset(env, null, {
    layer: 'user',
    name: 'study',
    fields: { kind: 'research', mode: 'cold' },
    body: 'Read first.',
  });
  savePreset(env, workspace, {
    layer: 'workspace',
    name: 'notes',
    extends: 'study',
    fields: {},
    body: '',
  });
  expect(() => renamePreset(env, null, { name: 'study', to: 'brief', layer: 'user' })).toThrow(
    /used by preset notes/,
  );
});

test('dropping a workspace removes its stored originals', () => {
  const env = testHome();
  const repo = tempDirectory('repo-');
  mkdirSync(repo, { recursive: true });
  createWorkspace('shop', { env, repos: [repo] });
  const workspace = loadWorkspace('shop', env);
  writePreset(
    rucherPaths(env).config,
    'study',
    '---\nkind: research\nmode: cold\n---\nFirst text.\n',
  );
  customizePreset(env, workspace, { name: 'study', layer: 'workspace' });
  savePreset(env, workspace, {
    layer: 'workspace',
    name: 'study',
    extends: 'study',
    fields: {},
    body: 'Mine.',
  });
  const originals = join(rucherPaths(env).state, 'originals', 'presets', 'workspace', 'shop');
  expect(existsSync(originals)).toBe(true);
  dropWorkspace('shop', { env });
  expect(existsSync(originals)).toBe(false);
});

test('a preset on a harness that is off says so', () => {
  const { env, workspace, user } = setup();
  const draft = {
    layer: 'user' as const,
    name: 'quick',
    fields: { kind: 'research', mode: 'cold', run: { harness: 'grok-build' } },
    body: 'Look.',
  };
  expect(checkPresetDraft(env, workspace, draft).warnings).toEqual([]);
  mkdirSync(user, { recursive: true });
  const off = { harness: { 'grok-build': { enabled: false } } };
  writeFileSync(join(user, 'config.json'), JSON.stringify(off));
  expect(checkPresetDraft(env, workspace, draft).warnings).toEqual([
    'grok-build is off in Harnesses. Choose another one, or turn it on.',
  ]);
});

type Setup = ReturnType<typeof setup>;

function filesOf({ env, workspace, user }: Setup): Record<string, string> {
  const found: Record<string, string> = {};
  for (const root of [user, workspace.definition, join(rucherPaths(env).state, 'originals')]) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      const path = join(root, entry);
      if (path.endsWith('.md')) found[path] = readFileSync(path, 'utf8');
    }
  }
  return found;
}

test.each(['user', 'workspace'] as const)(
  'every change of a type or a preset is undone file for file on the %s layer',
  (layer) => {
    const at = setup();
    const { env, workspace } = at;
    const below = layer === 'user' ? 'built-in' : 'user';
    if (below === 'user') {
      savePreset(env, workspace, {
        layer: 'user',
        name: 'study',
        fields: { kind: 'research' },
        body: 'First.',
      });
    }
    const name = layer === 'user' ? 'feature' : 'study';
    const draft = { layer, name, extends: name, fields: {}, body: 'Mine.' };
    const undone = (family: 'kinds' | 'presets', change: () => unknown) => {
      const before = filesOf(at);
      const { undo } = undoable(workspace, family, change);
      const after = filesOf(at);
      expect(after).not.toEqual(before);
      undoDefinitionChange(workspace, family, undo!);
      expect(filesOf(at)).toEqual(before);
      // Again, to leave the change in place for the next one.
      change();
      expect(filesOf(at)).toEqual(after);
    };

    undone('presets', () => customizePreset(env, workspace, { name, layer }));
    undone('presets', () => savePreset(env, workspace, draft));
    undone('presets', () =>
      savePreset(env, workspace, draft, `---\nname: ${name}\nextends: ${name}\n---\nRaw.\n`),
    );
    // The stored original no longer matches the one below, as after an update.
    const [original] = Object.keys(filesOf(at)).filter((path) =>
      path.includes(join('originals', 'presets', layer)),
    );
    writeFileSync(original!, 'Older.');
    undone('presets', () => choosePresetOriginal(env, workspace, name, 'keep'));
    writeFileSync(original!, 'Older.');
    undone('presets', () => choosePresetOriginal(env, workspace, name, 'take'));
    undone('presets', () => deletePreset(env, workspace, name));

    undone('kinds', () =>
      saveDefinition(env, workspace, {
        layer,
        name: 'checker',
        fields: CHECKER,
        body: 'Check.',
      }),
    );
    undone('kinds', () =>
      renameDefinition(env, workspace, { name: 'checker', to: 'auditor', layer }),
    );
    undone('kinds', () => deleteDefinition(env, workspace, 'auditor'));
  },
);

test('an undo is refused after an outside edit or a newer change, and leaves the files', () => {
  const at = setup();
  const { env, workspace } = at;
  const save = (body: string) =>
    undoable(workspace, 'kinds', () =>
      saveDefinition(env, workspace, { layer: 'user', name: 'checker', fields: CHECKER, body }),
    );
  const first = save('One.');
  const second = save('Two.');
  save('One.');
  expect(save('One.').undo).toBeNull();
  const kept = filesOf(at);
  expect(() => undoDefinitionChange(workspace, 'kinds', first.undo!)).toThrow(
    /checker\.md changed since: nothing was undone/,
  );
  expect(() => undoDefinitionChange(workspace, 'kinds', second.undo!)).toThrow(/changed since/);
  const last = save('Three.');
  expect(() => undoDefinitionChange(null, 'kinds', last.undo!)).toThrow(/Nothing to undo/);
  expect(() => undoDefinitionChange(workspace, 'presets', last.undo!)).toThrow(/Nothing to undo/);
  writeFileSync(last.result.path, `${readFileSync(last.result.path, 'utf8')}By hand.\n`);
  const edited = filesOf(at);
  expect(edited).not.toEqual(kept);
  expect(() => undoDefinitionChange(workspace, 'kinds', last.undo!)).toThrow(/changed since/);
  expect(filesOf(at)).toEqual(edited);
});

test('a changed original is named by the layer that holds its text', () => {
  const { env, workspace } = setup();
  const name = 'feature';
  customizePreset(env, null, { name, layer: 'user' });
  savePreset(env, workspace, {
    layer: 'workspace',
    name,
    extends: name,
    fields: {},
    body: 'Mine.',
  });
  const [original] = Object.keys(filesOf({ env, workspace, user: rucherPaths(env).config })).filter(
    (path) => path.includes('originals'),
  );
  writeFileSync(original!, 'Older.');
  expect(originalState(env, workspace, 'presets', name).originalLayer).toBe('built-in');
  savePreset(env, null, { layer: 'user', name, extends: name, fields: {}, body: 'Global.' });
  expect(originalState(env, workspace, 'presets', name).originalLayer).toBe('user');
});
