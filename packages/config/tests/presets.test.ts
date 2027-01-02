import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  BUILT_IN_PRESETS,
  loadKinds,
  loadPresets,
  type PresetCommandNames,
  presetText,
  presetValues,
} from '../src/index.ts';

function setup(commands?: PresetCommandNames) {
  const user = mkdtempSync(join(tmpdir(), 'user-'));
  const definition = mkdtempSync(join(tmpdir(), 'workspace-'));
  const write = (folder: string, directory: string, name: string, text: string) => {
    mkdirSync(join(folder, directory), { recursive: true });
    writeFileSync(join(folder, directory, `${name}.md`), text);
  };
  const workspace = { definition };
  return {
    user,
    workspace,
    preset: (name: string, text: string) => write(user, 'presets', name, text),
    shared: (name: string, text: string) => write(definition, 'presets', name, text),
    kind: (name: string, text: string) => write(user, 'kinds', name, text),
    load: () => loadPresets(loadKinds(user, workspace), user, workspace, commands),
  };
}

const PERSONAL = `---
name: feature
extends: feature
run: { harness: claude-code, model: opus, effort: medium }
---
Way of working:
- implement: sonnet, effort medium.
`;

test('the built-in feature is a forked plan without a model', () => {
  const { load } = setup();
  const feature = load().resolved.get('feature')!;
  expect(feature.value).toEqual({ kind: 'plan', mode: 'fork' });
  expect(presetText(feature)).toContain('3 rounds at most');
  expect(load().problems).toEqual([]);
});

test('a personal feature holding only its differences resolves over the built-in one', () => {
  const { preset, load } = setup();
  preset('feature', PERSONAL);
  const feature = load().resolved.get('feature')!;
  expect(feature.value).toEqual({
    kind: 'plan',
    mode: 'fork',
    run: { harness: 'claude-code', model: 'opus', effort: 'medium' },
  });
  expect(presetValues(feature).map(({ key, source }) => `${key} ${source.layer}`)).toEqual([
    'kind built-in',
    'run.harness user',
    'run.model user',
    'run.effort user',
    'mode built-in',
    'text user',
  ]);
  expect(presetText(feature)).toMatch(/^Way of working/);
});

test('run merges value by value, and another harness drops the model and effort below', () => {
  const { preset, shared, load } = setup();
  preset('feature', '---\nextends: feature\nrun: claude-code/opus\n---\n');
  shared('feature', '---\nextends: feature\nrun: { effort: low }\n---\n');
  expect(load().resolved.get('feature')!.value.run).toEqual({
    harness: 'claude-code',
    model: 'opus',
    effort: 'low',
  });
  shared('feature', '---\nextends: feature\nrun: { harness: grok-build }\n---\n');
  expect(load().resolved.get('feature')!.value.run).toEqual({ harness: 'grok-build' });
});

test.each([
  ['kind: nothing', 'kind: no kind named nothing'],
  ['mode: fork', 'kind is required'],
  ['kind: plan\nmode: sideways', 'mode: '],
  ['kind: plan\nrun: { effort: huge }', 'run.effort: '],
  ['kind: plan\nrun: { model: 3 }', 'run.model: '],
  ['kind: plan\nrun: { harness: codex }', 'run.harness: '],
  ['kind: plan\nrun: codex/opus', 'run: run uses a harness'],
  ['kind: plan\nrun: 3', 'run: harness/model'],
  ['kind: plan\nrun: { speed: fast }', 'unknown key run.speed'],
  ['kind: plan\ncolor: red', 'unknown key color'],
  ['extends: nothing', 'extends nothing, which is not defined'],
  ['name: gui:vim\nkind: plan', '":" marks a namespace'],
])('reports %j with its file', (frontmatter, message) => {
  const { preset, load } = setup();
  preset('bad', `---\n${frontmatter}\n---\n`);
  const [problem] = load().problems;
  expect(problem?.path).toMatch(/presets\/bad\.md$/);
  expect(problem?.message).toContain(message);
  expect([...load().resolved.keys()]).toEqual(['feature']);
});

test('a circular extends is reported', () => {
  const { preset, load } = setup();
  preset('one', '---\nextends: two\nkind: plan\n---\n');
  preset('two', '---\nextends: one\n---\n');
  expect(load().problems.map((problem) => problem.message)).toEqual([
    expect.stringContaining('extends cycle'),
    expect.stringContaining('extends cycle'),
  ]);
});

test('a broken file hides neither the others nor the preset it would replace', () => {
  const { preset, load } = setup();
  preset('feature', '---\n: [\n---\n');
  preset('quick', '---\nkind: implement\n---\n');
  const presets = load();
  expect([...presets.resolved.keys()]).toEqual(['feature', 'quick']);
  expect(presets.resolved.get('feature')!.layer).toBe('built-in');
  expect(presets.problems).toHaveLength(1);
});

test('mode cold needs a kind a cold agent can run', () => {
  const { preset, kind, load } = setup();
  kind(
    'notes',
    '---\nabbr: nt\nmode: fork\naccess: read-only\nproduces: [report]\nsupervisor: [read]\nthen: [none]\n---\n',
  );
  preset('jot', '---\nkind: notes\nmode: cold\n---\n');
  expect(load().problems[0]?.message).toContain('mode: cold needs a built-in kind');
});

test('a draft is read in place of its file, and a partial draft still merges', () => {
  const { preset, load, user, workspace } = setup();
  preset('study', '---\nkind: research\nmode: cold\n---\nOld.\n');
  const path = [...load().all].find((definition) => definition.name === 'study')!.path!;
  const kinds = loadKinds(user, workspace);
  const drafted = loadPresets(kinds, user, workspace, undefined, {
    path,
    source: '---\nkind: research\nmode: cold\n---\nNew.\n',
  });
  expect(presetText(drafted.resolved.get('study')!)).toBe('New.');
  const partial = loadPresets(kinds, user, workspace, undefined, {
    path,
    source: '---\nkind: research\nmode: nope\n---\nNew.\n',
  });
  expect(partial.problems[0]?.message).toMatch(/mode/);
  expect(partial.merged.get(partial.top.get('study')!)?.value.kind).toBe('research');
});

test('a shipped command refuses its name, a file only warns', () => {
  const { preset, load } = setup({
    shipped: new Map([['compact', 'a Claude Code command']]),
    files: new Map([['feature', 'the skill there']]),
  });
  preset('compact', '---\nkind: plan\n---\n');
  const presets = load();
  expect([...presets.resolved.keys()]).toEqual(['feature']);
  expect(presets.problems[0]?.message).toBe('name: /compact is already a Claude Code command');
  expect(presets.warnings.map(({ message }) => message)).toEqual([
    'name: /feature is also the skill there',
  ]);
});

const replaced = (registry: ReturnType<ReturnType<typeof setup>['load']>) =>
  registry.warnings
    .filter((warning) => warning.about === 'text')
    .map(({ name, layer, message }) => `${name} ${layer} ${message}`);

test('a text of its own under a built-in name is warned about, once, by the layer that has it', () => {
  const { preset, shared, load } = setup();
  expect(replaced(load())).toEqual([]);
  preset('feature', PERSONAL);
  expect(replaced(load())).toEqual([
    expect.stringMatching(/^feature user text: replaces the built-in text and its final verify/),
  ]);
  shared('feature', '---\nextends: feature\nrun: { effort: low }\n---\n');
  expect(replaced(load())).toEqual([expect.stringMatching(/^feature user /)]);
  shared('feature', '---\nextends: feature\n---\nOurs.\n');
  expect(replaced(load())).toEqual([expect.stringMatching(/^feature workspace /)]);
});

test('a copy of the built-in text is not warned about', () => {
  const { preset, load } = setup();
  const { text } = BUILT_IN_PRESETS.find(({ name }) => name === 'feature')!;
  preset('feature', `---\nkind: plan\n---\n\n${text}\n\n`);
  expect(load().resolved.get('feature')?.layer).toBe('user');
  expect(replaced(load())).toEqual([]);
});

test('a built-in name with no text at all is warned about', () => {
  const { preset, load } = setup();
  preset('feature', '---\nkind: plan\n---\n');
  const dropped = [expect.stringMatching(/^feature user text: has none, so the built-in text/)];
  expect(replaced(load())).toEqual(dropped);
  preset('bare', '---\nkind: plan\n---\n');
  preset('feature', '---\nextends: bare\n---\n');
  expect(load().problems).toEqual([]);
  expect(replaced(load())).toEqual(dropped);
});

test('keys alone, or another name, replace no built-in text', () => {
  const { preset, shared, load } = setup();
  preset('feature', '---\nextends: feature\nrun: { model: opus }\n---\n');
  shared('feature', '---\nextends: feature\nlevel: 2\n---\n');
  preset('quick', '---\nextends: feature\n---\nMine.\n');
  expect(load().problems).toEqual([]);
  expect(replaced(load())).toEqual([]);
});
