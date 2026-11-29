import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vite-plus/test';
import {
  KIND_NAMES,
  parseKind,
  PLUGIN_DIRECTORY,
  pluginFiles,
  readKinds,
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

test('every kind has a launch skill, a final-action shortcut, and finish covers them all', () => {
  expect([...files.keys()].sort()).toEqual([
    'agents/research.md',
    'agents/review.md',
    'skills/analyze/SKILL.md',
    'skills/apply/SKILL.md',
    'skills/finish/SKILL.md',
    'skills/implement/SKILL.md',
    'skills/inject/SKILL.md',
    'skills/research/SKILL.md',
    'skills/review/SKILL.md',
    'skills/triage/SKILL.md',
    'skills/validate/SKILL.md',
  ]);
  const finish = files.get('skills/finish/SKILL.md') ?? '';
  for (const heading of [
    'research: inject',
    'analyze: validate',
    'implement: apply',
    'review: triage',
  ]) {
    expect(finish).toContain(`## ${heading}`);
  }
});

test('frontmatter is valid and only the shortcuts are kept from the model', () => {
  for (const [path, content] of files) {
    const fields = frontmatterOf(content);
    const [folder, name] = path.split('/');
    expect(fields.name).toBe(folder === 'agents' ? name?.replace('.md', '') : name);
    expect(fields.description).toBeTruthy();
  }
  for (const kind of KIND_NAMES) {
    const launch = frontmatterOf(files.get(`skills/${kind}/SKILL.md`) ?? '');
    expect(launch['disable-model-invocation']).toBeUndefined();
    expect(launch['argument-hint']).toBeTruthy();
  }
  for (const alias of ['inject', 'validate', 'apply', 'triage']) {
    const content = files.get(`skills/${alias}/SKILL.md`) ?? '';
    expect(frontmatterOf(content)['disable-model-invocation']).toBe('true');
    expect(content).toContain('Arguments: $ARGUMENTS');
  }
});

test('a launch skill carries its contract, and a shortcut only its own final action', () => {
  const research = files.get('skills/research/SKILL.md') ?? '';
  expect(research).toContain('## Contract to put in the prompt');
  expect(research).toContain('`## For the main`');
  const validate = files.get('skills/validate/SKILL.md') ?? '';
  expect(validate).toContain('Only analyze agents qualify.');
  expect(validate).toContain('agent_answer');
  expect(validate).not.toContain('review_decide');
});

test('cold agents keep the contract, a model, and no write tools', () => {
  for (const kind of ['research', 'review']) {
    const content = files.get(`agents/${kind}.md`) ?? '';
    const fields = frontmatterOf(content);
    expect(fields.name).toBe(kind);
    expect(fields.model).toMatch(/^(sonnet|opus|inherit)$/);
    expect(fields.disallowedTools).toBe('Edit, Write, NotebookEdit');
    expect(content).toContain('agent_done');
  }
  expect(existsSync(`${PLUGIN_DIRECTORY}/agents/analyze.md`)).toBe(false);
});

test('a kind document must declare its kind and its three sections', () => {
  expect(() => parseKind('research', '---\nkind: analyze\n---\n')).toThrow(/declares kind/);
  expect(() => parseKind('research', '---\nkind: research\n---\n## Launch\n\nx\n')).toThrow(
    /needs Launch, Contract and Final action/,
  );
});
