import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { builtInKind } from '@rucher/carnet';
import { expect, test } from 'vite-plus/test';
import {
  CARNET_PROMPT_DIRECTORY,
  carnetPromptFiles,
  KIND_NAMES,
  LAUNCH_DIRECTORY,
  parseKind,
  PLUGIN_DIRECTORY,
  pluginFiles,
  readActions,
  readKinds,
  writeKindFiles,
} from '../scripts/kinds.ts';

const files = pluginFiles(readKinds());
// The built-ins with a start command of their own.
const LAUNCHED = KIND_NAMES.filter((kind) => kind !== 'free');

function frontmatterOf(text: string): Record<string, string> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match?.[1]) throw new Error('no frontmatter');
  const fields: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const separator = line.indexOf(': ');
    const key = line.slice(0, separator);
    const raw = line.slice(separator + 2);
    // A plain YAML scalar can't hold ': ' or start with '[', so those must be quoted.
    if (raw.startsWith('"')) fields[key] = JSON.parse(raw) as string;
    else if (raw.startsWith("'")) fields[key] = raw.slice(1, -1).replaceAll("''", "'");
    else {
      expect(raw).not.toMatch(/: |^\[/);
      fields[key] = raw;
    }
  }
  return fields;
}

test('the plugin skills and agents are generated from docs/kinds', () => {
  for (const [path, content] of files) {
    expect(readFileSync(`${PLUGIN_DIRECTORY}/${path}`, 'utf8')).toBe(content);
  }
});

test('every built-in but free has a start command, and next covers every next action', () => {
  expect([...files.keys()].sort()).toEqual([
    'agents/implement.md',
    'agents/plan.md',
    'agents/research.md',
    'agents/review.md',
    'commands/start/implement/SKILL.md',
    'commands/start/plan/SKILL.md',
    'commands/start/research/SKILL.md',
    'commands/start/review/SKILL.md',
    'skills/next/SKILL.md',
  ]);
  const next = files.get('skills/next/SKILL.md') ?? '';
  expect(frontmatterOf(next).name).toBe('next');
  expect(next).toContain('`agent_report`');
  expect(next).toContain('the first agent of "Waiting on you"');
  expect(next).toContain('`Next:` steps');
  expect(next.length).toBeLessThan(1000);
});

test('Carnet holds every next step and contract, generated from docs/actions and docs/kinds', () => {
  const actions = readActions();
  for (const [file, content] of carnetPromptFiles(readKinds(), actions)) {
    expect(readFileSync(`${CARNET_PROMPT_DIRECTORY}/${file}`, 'utf8')).toBe(content);
  }
  const parts = Object.fromEntries(
    actions.map((action) => [action.name, Object.keys(action.parts)]),
  );
  expect(parts).toEqual({
    apply: ['ask', 'option', 'steps', 'commit'],
    close: ['option'],
    inject: ['option', 'steps', 'route'],
    later: ['option'],
    modify: ['option'],
    plan: ['ask'],
    promote: ['option'],
    question: ['questions'],
    read: ['ask'],
    'resume-source': ['option', 'route'],
    spawn: ['option', 'route'],
    triage: ['triage', 'decide', 'route', 'after'],
    waves: ['option'],
  });
  const triage = actions.find((action) => action.name === 'triage')?.parts ?? {};
  expect(triage.decide).toContain('**Pass 1, what:**');
  expect(triage.route).toContain('**Accept all recommended (Recommended);**');
  expect(triage.route).toContain('{{routes}}');
  expect(triage.after).toContain(
    "attachments: [{type: 'findings', review: <review name>, n: [..]}]",
  );
  expect(Object.values(triage).join('\n')).not.toContain('review_brief');
  const apply = actions.find((action) => action.name === 'apply')?.parts ?? {};
  expect(apply.commit).toContain('**Commit (Recommended):**');
  expect(actions.find((action) => action.name === 'plan')?.parts.ask).toContain(
    '`rucher report <name> --edit`',
  );
  const inject = actions.find((action) => action.name === 'inject')?.parts.option ?? '';
  expect(inject).toContain('**Inject:**');
  expect(inject).toContain('**Inject and summarize:**');
});

test('start commands ask for a task name without a kind word, and a review is named <target>-check', () => {
  for (const kind of ['research', 'plan', 'implement']) {
    expect(files.get(`commands/start/${kind}/SKILL.md`)).toContain('without a kind word');
  }
  expect(files.get('commands/start/review/SKILL.md')).toContain('`<target>-check`');
});

test('launch descriptions route understanding to research and planned changes to plan', () => {
  const description = (kind: string) =>
    String(frontmatterOf(files.get(`${LAUNCH_DIRECTORY}/${kind}/SKILL.md`) ?? '').description);
  expect(description('research')).toContain('how something works');
  expect(description('plan')).toContain('for understanding alone, use research');
  expect(description('plan')).toContain('never the built-in Plan subagent or plan mode');
});

test('frontmatter is valid and every command stays reachable by the model', () => {
  for (const [path, content] of files) {
    const fields = frontmatterOf(content);
    const name = path.startsWith('agents/')
      ? path.slice('agents/'.length, -'.md'.length)
      : path.split('/').at(-2);
    expect(fields.name).toBe(name);
    expect(fields.description).toBeTruthy();
    expect(fields['disable-model-invocation']).toBeUndefined();
  }
  for (const kind of LAUNCHED) {
    const launch = files.get(`${LAUNCH_DIRECTORY}/${kind}/SKILL.md`) ?? '';
    expect(frontmatterOf(launch)['argument-hint']).toBeTruthy();
    expect(launch).toContain('Arguments: $ARGUMENTS');
  }
});

test('a start command leaves the contract to Carnet; a cold agent keeps it in its definition', () => {
  for (const kind of LAUNCHED) {
    const launch = files.get(`${LAUNCH_DIRECTORY}/${kind}/SKILL.md`) ?? '';
    expect(launch).not.toContain('## Contract');
    expect(launch).not.toContain('the contract below');
  }
  expect(files.get(`${LAUNCH_DIRECTORY}/implement/SKILL.md`)).toContain(
    'Your contract and brief: `agent_brief` with your name.',
  );
  expect(files.get('agents/research.md')).toContain('`## For the main`');
});

test('writing the plugin removes the folders it no longer generates', () => {
  const plugin = mkdtempSync(join(tmpdir(), 'rucher-plugin-'));
  for (const stale of [
    'skills/validate',
    'skills/report',
    'skills/research',
    'commands/start/analyze',
  ]) {
    mkdirSync(join(plugin, stale), { recursive: true });
    writeFileSync(join(plugin, stale, 'SKILL.md'), 'stale');
  }
  mkdirSync(join(plugin, 'skills/rucher'), { recursive: true });
  writeFileSync(join(plugin, 'skills/rucher/SKILL.md'), 'kept');
  writeKindFiles(plugin);
  expect(existsSync(join(plugin, 'skills/validate'))).toBe(false);
  expect(existsSync(join(plugin, 'skills/report'))).toBe(false);
  expect(existsSync(join(plugin, 'skills/research'))).toBe(false);
  expect(existsSync(join(plugin, 'commands/start/analyze'))).toBe(false);
  expect(readFileSync(join(plugin, 'skills/rucher/SKILL.md'), 'utf8')).toBe('kept');
  expect(existsSync(join(plugin, 'commands/start/review/SKILL.md'))).toBe(true);
});

test('cold agents keep the contract, no fixed model, and Write only for their report', () => {
  for (const kind of ['research', 'review']) {
    const content = files.get(`agents/${kind}.md`) ?? '';
    const fields = frontmatterOf(content);
    expect(fields.name).toBe(kind);
    expect(fields.model).toBeUndefined();
    expect(fields.disallowedTools).toBe('Edit, NotebookEdit');
    expect(content).toContain('no Write except your report in the scratchpad');
    expect(content).toContain('agent_done');
  }
  expect(existsSync(`${PLUGIN_DIRECTORY}/agents/analyze.md`)).toBe(false);
});

test('the cold plan agent stays read-only, and the cold implement agent edits from its worktree', () => {
  const plan = files.get('agents/plan.md') ?? '';
  expect(frontmatterOf(plan).disallowedTools).toBe('Edit, NotebookEdit');
  expect(plan).toContain('`agent_brief`');
  const implement = files.get('agents/implement.md') ?? '';
  expect(frontmatterOf(implement).disallowedTools).toBeUndefined();
  expect(frontmatterOf(implement).model).toBeUndefined();
  expect(implement).toContain('`cd <worktree> &&`');
  expect(implement).toContain('git reset --hard');
});

test('each kind document declares the mode Carnet launches it in by default', () => {
  for (const doc of readKinds()) expect(doc.fields.mode).toBe(builtInKind(doc.kind)?.fields.mode);
});

test('a kind document must declare its name, valid fields and its contract', () => {
  expect(() => parseKind('research', '---\nname: analyze\n---\n')).toThrow(/declares name analyze/);
  expect(() => parseKind('research', '---\nname: research\nmode: sideways\n---\n')).toThrow(
    /docs\/kinds\/research.md: mode/,
  );
  expect(() => parseKind('research', '---\nname: research\n---\n## Launch\n\nx\n')).toThrow(
    /needs a Contract section/,
  );
});
