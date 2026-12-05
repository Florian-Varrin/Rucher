import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  KIND_NAMES,
  LAUNCH_DIRECTORY,
  parseKind,
  PLUGIN_DIRECTORY,
  pluginFiles,
  readKinds,
  writeKindFiles,
} from '../scripts/kinds.ts';

const files = pluginFiles(readKinds());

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

test('every kind has a start command, and next covers every next action', () => {
  expect([...files.keys()].sort()).toEqual([
    'agents/research.md',
    'agents/review.md',
    'commands/start/implement/SKILL.md',
    'commands/start/plan/SKILL.md',
    'commands/start/research/SKILL.md',
    'commands/start/review/SKILL.md',
    'skills/next/SKILL.md',
  ]);
  const report = files.get('skills/next/SKILL.md') ?? '';
  expect(frontmatterOf(report).name).toBe('next');
  expect(report).toContain('`agent_report(name?)`');
  expect(report).toContain('the first agent of "Waiting on you"');
  expect(report).toContain('**Commit (Recommended):**');
  for (const heading of [
    'research: inject',
    'plan: validate',
    'implement: apply',
    'review: triage',
  ]) {
    expect(report).toContain(`## ${heading}`);
  }
  expect(report).toContain('agent_promote(name, kind: plan)');
  expect(report).toContain('with `kind: implement`');
  expect(report).toContain('`rucher report <name> --edit`');
  expect(report).toContain('**Pass 1, what:**');
  expect(report).toContain('**Accept all recommended (Recommended);**');
  expect(report).toContain('**Discuss:**');
  expect(report).toContain('**Later:**');
  expect(report).toContain("attachments: [{type: 'findings', review: <review name>, n: [..]}]");
  expect(report).not.toContain('review_brief');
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
  for (const kind of KIND_NAMES) {
    const launch = files.get(`${LAUNCH_DIRECTORY}/${kind}/SKILL.md`) ?? '';
    expect(frontmatterOf(launch)['argument-hint']).toBeTruthy();
    expect(launch).toContain('Arguments: $ARGUMENTS');
  }
});

test('a start command carries its contract', () => {
  const research = files.get(`${LAUNCH_DIRECTORY}/research/SKILL.md`) ?? '';
  expect(research).toContain('## Contract to put in the prompt');
  expect(research).toContain('`## For the main`');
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

test('a kind document must declare its kind and its three sections', () => {
  expect(() => parseKind('research', '---\nkind: analyze\n---\n')).toThrow(/declares kind/);
  expect(() => parseKind('research', '---\nkind: research\n---\n## Launch\n\nx\n')).toThrow(
    /needs Launch, Contract and Next action/,
  );
});
